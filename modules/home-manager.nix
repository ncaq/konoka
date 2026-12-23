# konokaのビルド済みプラグインをhome-manager経由でAIコーディングアシスタントへ接続するモジュール。
# `konokaFlake`にはこのリポジトリのflake(self)を、
# `pluginNames`にはflake.nixが導出したプラグイン名の一覧を渡す。
# パッケージの導出と同じ一覧を受け取ることで、
# 存在しないパッケージ名を参照する齟齬を防ぐ。
{ konokaFlake, pluginNames }:
{
  lib,
  pkgs,
  config,
  ...
}:
let
  cfg = config.konoka;

  # 未対応システムでは属性欠落の分かりにくいエラーではなく、
  # 対応システムが分かるメッセージで失敗させる。
  konokaPackages =
    let
      inherit (pkgs.stdenv.hostPlatform) system;
    in
    assert lib.assertMsg (konokaFlake.packages ? ${system})
      "konokaはシステム${system}に対応していません。対応システム: ${lib.concatStringsSep ", " (lib.attrNames konokaFlake.packages)}";
    konokaFlake.packages.${system};

  # プラグイン名からビルド済みパッケージへの辞書。
  plugins = lib.getAttrs pluginNames konokaPackages;

  # skillsを持つプラグインの名前リスト。
  # `skills/`ディレクトリの有無で判定するため、
  # hookのみで構成されるプラグイン(例: rm-to-trash)は自動的に除外される。
  skillPluginNames = lib.filter (
    pluginName: builtins.pathExists (../plugins + "/${pluginName}/skills")
  ) pluginNames;

  # 各プラグイン内のskillsサブディレクトリをフラットに展開する。
  # パスにはビルド済みパッケージ側ではなくソース側を参照する。
  # home-managerのopencodeモジュールはパスの種別判定のために評価時にパスを読むので、
  # パッケージ側を参照すると評価時にビルドが必要になり、
  # 別システム向けの構成をビルドなしで評価出来なくなるため。
  # ヘルパースクリプトのビルド生成物はプラグインルート直下にありスキルディレクトリには含まれず、
  # スキルの埋め込みコマンドは`extraPackages`によるPATH経由で解決されるため、
  # ソース側を参照しても機能は欠けない。
  skillEntries = lib.concatMap (
    pluginName:
    map (skillName: {
      inherit pluginName skillName;
      path = ../plugins + "/${pluginName}/skills/${skillName}";
    }) (lib.attrNames (builtins.readDir (../plugins + "/${pluginName}/skills")))
  ) skillPluginNames;

  # スキル名からそれを提供するプラグイン名のリストへの辞書。
  # 複数プラグインが同名のスキルを持つとフラット展開時に片方が消えるため、
  # 検出できるように所有者一覧を組み立てる。
  skillOwners = lib.mapAttrs (_skillName: map (entry: entry.pluginName)) (
    lib.groupBy (entry: entry.skillName) skillEntries
  );

  skillNameConflicts = lib.filterAttrs (_skillName: owners: 1 < lib.length owners) skillOwners;

  skills =
    assert lib.assertMsg (
      skillNameConflicts == { }
    ) "konokaプラグイン間でスキル名が衝突しています: ${builtins.toJSON skillNameConflicts}";
    lib.listToAttrs (map (entry: lib.nameValuePair entry.skillName entry.path) skillEntries);
in
{
  options.konoka = {
    claude-code.enable = lib.mkEnableOption "loading konoka plugins into Claude Code";
    opencode.enable = lib.mkEnableOption "loading konoka skills into OpenCode";
  };

  config = lib.mkMerge [
    {
      # konoka側だけを有効にしてもhome-manager側の設定が丸ごと捨てられて、
      # 警告もエラーも出ずに何も起きないため、
      # 起こりやすい設定ミスとして明示的なエラーで検出する。
      assertions = [
        {
          assertion = cfg.claude-code.enable -> config.programs.claude-code.enable;
          message = "konoka.claude-code.enableには`programs.claude-code.enable = true`が必要です";
        }
        {
          assertion = cfg.opencode.enable -> config.programs.opencode.enable;
          message = "konoka.opencode.enableには`programs.opencode.enable = true`が必要です";
        }
      ];
    }
    (lib.mkIf cfg.claude-code.enable {
      # プラグインは`programs.claude-code.plugins`へ渡さずに、
      # `CLAUDE_CODE_PLUGIN_DIRS`でセッションへ読み込ませる。
      # `programs.claude-code.plugins`はプラグインを`~/.claude/skills/`へ置くが、
      # そこに置いたプラグインは、同じ名前のマーケットプレイス版がインストールされていると読み込まれない。
      # マーケットプレイス版は、他のプラグインから依存されていると、
      # 利用者が頼まなくてもプロジェクトごとにインストールされることがある。
      # `CLAUDE_CODE_PLUGIN_DIRS`のプラグインは`--plugin-dir`で渡したものと同じ扱いになり、
      # 同じ名前のマーケットプレイス版より優先されて、他のプラグインの依存の宣言も満たす。
      # 両方へ渡すと`~/.claude/skills/`の側が全て読み込めなかったプラグインとして表示されるので、
      # `programs.claude-code.plugins`へは渡さない。
      # シェルの環境変数ではなく設定の`env`に書くのは、
      # ログインし直さなくても、どこから起動したClaude Codeにも届くようにするため。
      # 文字列の定義は他の定義とマージできないので、
      # 利用者が同じ環境変数を自分でも定義すると評価がエラーになる。
      # 利用者自身のプラグインは`programs.claude-code.plugins`で足してもらう。
      programs.claude-code.settings.env.CLAUDE_CODE_PLUGIN_DIRS = lib.concatMapStringsSep ":" (
        plugin: "${plugin}"
      ) (lib.attrValues plugins);
    })
    (lib.mkIf cfg.opencode.enable {
      programs.opencode = {
        # スキルは`~/.config/opencode/skills/<skill>/`へそれぞれsymlinkされる。
        inherit skills;
        # スキルの埋め込みコマンド(`commit-prepare`など)を呼び出せるように、
        # OpenCodeプロセスのPATHへプラグインの`bin/`を追加する。
        # `bin/`を持たないプラグインが混ざっても`makeBinPath`が単に空を返すだけで害はないため、
        # 対象を絞らず全プラグインをまとめて渡す。
        extraPackages = lib.attrValues plugins;
      };
    })
  ];
}
