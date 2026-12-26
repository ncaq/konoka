{
  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.11";
    flake-parts.url = "github:hercules-ci/flake-parts";
    treefmt-nix = {
      url = "github:numtide/treefmt-nix";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    # home-managerモジュールの検証にのみ使用する。
    home-manager = {
      url = "github:nix-community/home-manager/release-26.11";
      inputs.nixpkgs.follows = "nixpkgs";
    };
  };

  outputs =
    inputs@{
      nixpkgs,
      flake-parts,
      treefmt-nix,
      ...
    }:
    let
      inherit (nixpkgs) lib;

      # plugins/配下の実ディレクトリからプラグイン一覧を導出する。
      # ビルド設定ファイルの有無で種別を判定するため、
      # プラグインを追加してもここに手動で一覧を追記する必要はなく、
      # パッケージ化やチェックからの漏れも起きない。
      # system非依存なのでmkFlakeの外で導出し、
      # perSystemとhome-managerモジュールが同じ一覧を共有する。
      pluginDirOf = pluginName: ./plugins + "/${pluginName}";
      pluginNames = lib.attrNames (
        lib.filterAttrs (_name: type: type == "directory") (builtins.readDir ./plugins)
      );
      npmPluginNames = lib.filter (
        pluginName: builtins.pathExists (pluginDirOf pluginName + "/package.json")
      ) pluginNames;
      rustPluginNames = lib.filter (
        pluginName: builtins.pathExists (pluginDirOf pluginName + "/Cargo.toml")
      ) pluginNames;
      staticPluginNames = lib.subtractLists (npmPluginNames ++ rustPluginNames) pluginNames;
    in
    flake-parts.lib.mkFlake { inherit inputs; } {
      imports = [
        treefmt-nix.flakeModule
      ];

      systems = [
        "aarch64-linux"
        "x86_64-linux"
      ];

      # ビルド済みプラグイン一式をClaude CodeやOpenCodeへ接続するhome-managerモジュール。
      flake.homeModules.default = import ./modules/home-manager.nix {
        konokaFlake = inputs.self;
        inherit pluginNames;
      };

      perSystem =
        {
          lib,
          system,
          ...
        }:
        let
          pkgs = import nixpkgs {
            inherit system;
            config.allowUnfreePredicate =
              pkg:
              builtins.elem (lib.getName pkg) [
                # konokaは今はclaude-code向けのプラグインを作っているリポジトリなので、
                # claude-code系への依存関係が発生しても今更問題になる話ではありません。
                # 仕方なくプロプライエタリなソフトウェアを受け入れています。
                "claude-code"
              ];
          };
          inherit (pkgs) nodejs;

          # プラグインディレクトリのpackage.json/package-lock.jsonからnode_modulesを構築する。
          mkNodeModules =
            pluginDir:
            pkgs.importNpmLock.buildNodeModules {
              inherit nodejs;
              npmRoot = lib.fileset.toSource {
                root = pluginDir;
                fileset = lib.fileset.unions [
                  (pluginDir + "/package.json")
                  (pluginDir + "/package-lock.json")
                ];
              };
              derivationArgs = {
                # `importNpmLock`は`npm install --ignore-scripts`で依存を展開するため、
                # rootパッケージのprepareスクリプトが実行されない。
                # `effect-language-service patch`がtscにパッチを当てて、
                # effect診断をtscの診断の一部として有効化するパッケージがあるため、
                # `node_modules`がまだ書き込み可能なこの段階でprepareを実行する。
                preInstall = ''
                  npm run --if-present prepare
                '';
              };
            };

          # プラグインディレクトリのリストから全npmチェックのattrsetを生成する。
          pluginNpmChecks =
            let
              scriptList = [
                "lint:eslint"
                "lint:tsc"
                "test"
              ];
              mkPluginChecks =
                pluginDir:
                let
                  pluginName = builtins.baseNameOf pluginDir;
                  nodeModules = mkNodeModules pluginDir;
                  tsRoot = lib.fileset.toSource {
                    root = ./.;
                    fileset = lib.fileset.unions [
                      ./.editorconfig
                      ./.gitignore
                      pluginDir
                    ];
                  };
                  mkCheck =
                    script:
                    let
                      checkName = "${builtins.replaceStrings [ ":" ] [ "-" ] script}-${pluginName}";
                    in
                    lib.nameValuePair checkName (
                      pkgs.runCommand checkName
                        {
                          nativeBuildInputs = [
                            nodejs
                            pkgs.claude-code
                            pkgs.git
                            pkgs.importNpmLock.hooks.linkNodeModulesHook
                          ];
                          npmDeps = nodeModules;
                        }
                        ''
                          cp -r ${tsRoot}/. .
                          # nix storeから複製したファイル/ディレクトリはread-onlyのため、
                          # 書き込みを伴うツールが動くように書き込み権限を付与する。
                          # viteのconfig bundleやvitestのキャッシュ書き出しなどが該当する。
                          chmod -R u+w $NIX_BUILD_TOP
                          # vitestはnode_modules/.vitest-cacheなどに書き込むため、
                          # node_modules自体をストアへのリンクにするのではなく、
                          # 書き込み可能なディレクトリを作って中身をリンクする。
                          linkNodeModulesHook
                          cd plugins/${pluginName}
                          npm run ${script}
                          touch $out
                        ''
                    );
                in
                lib.listToAttrs (map mkCheck scriptList);
            in
            lib.foldl' lib.mergeAttrs { } (
              map (pluginName: mkPluginChecks (pluginDirOf pluginName)) npmPluginNames
            );

          # プラグインディレクトリのリストから全Rustチェックのattrsetを生成する。
          pluginRustChecks =
            let
              scriptList = [
                {
                  name = "cargo-clippy";
                  script = "cargo clippy --all-targets --frozen -- -D warnings";
                  extraInputs = with pkgs; [ clippy ];
                }
                {
                  # treefmtでも整形チェックは行えるが、
                  # プロジェクト固有の設定をこちらのほうが読み込みやすい。
                  name = "cargo-fmt";
                  script = "cargo fmt --all --check";
                  extraInputs = with pkgs; [ rustfmt ];
                }
                {
                  name = "cargo-test";
                  script = "cargo test --frozen";
                  extraInputs = [ ];
                }
              ];
              mkPluginChecks =
                pluginDir:
                let
                  pluginName = builtins.baseNameOf pluginDir;
                  rustSrc = lib.fileset.toSource {
                    root = ./.;
                    fileset = lib.fileset.unions [
                      (pluginDir + "/Cargo.lock")
                      (pluginDir + "/Cargo.toml")
                      (pluginDir + "/src")
                      # testsディレクトリは現状全プラグインが持つが、
                      # 将来のプラグインで欠けても評価が壊れないように防御的に包む。
                      (lib.fileset.maybeMissing (pluginDir + "/tests"))
                      # rustfmt.tomlは現状全プラグインが持つが、
                      # 将来のプラグインで欠けても評価が壊れないように防御的に包む。
                      (lib.fileset.maybeMissing (pluginDir + "/rustfmt.toml"))
                    ];
                  };
                  cargoDeps = pkgs.rustPlatform.importCargoLock {
                    lockFile = pluginDir + "/Cargo.lock";
                  };
                  mkCheck =
                    {
                      name,
                      script,
                      extraInputs,
                    }:
                    let
                      checkName = "${name}-${pluginName}";
                    in
                    lib.nameValuePair checkName (
                      pkgs.stdenv.mkDerivation {
                        name = checkName;
                        src = rustSrc;
                        sourceRoot = "source/plugins/${pluginName}";
                        inherit cargoDeps;
                        nativeBuildInputs =
                          with pkgs;
                          [
                            cargo
                            rustPlatform.cargoSetupHook
                            rustc
                          ]
                          ++ extraInputs;
                        buildPhase = ''
                          runHook preBuild
                          ${script}
                          runHook postBuild
                        '';
                        postBuild = ''
                          touch $out
                        '';
                        doCheck = false;
                        dontInstall = true;
                      }
                    );
                in
                lib.listToAttrs (map mkCheck scriptList);
            in
            lib.foldl' lib.mergeAttrs { } (
              map (pluginName: mkPluginChecks (pluginDirOf pluginName)) rustPluginNames
            );

          # プラグインのビルド済みパッケージ群。
          # nix store上のプラグインは読み込み専用でランタイムビルドが出来ないため、
          # ヘルパースクリプトのビルド生成物まで含めた完全なプラグインを提供する。
          pluginPackages =
            let
              pluginVersionOf =
                pluginName: (lib.importJSON (pluginDirOf pluginName + /.claude-plugin/plugin.json)).version;
              # ランタイムビルドの生成物と依存の展開先を除いたプラグインソース。
              pluginSourceOf =
                pluginName:
                let
                  pluginDir = pluginDirOf pluginName;
                in
                lib.fileset.toSource {
                  root = pluginDir;
                  fileset = lib.fileset.difference pluginDir (
                    lib.fileset.unions (
                      map (name: lib.fileset.maybeMissing (pluginDir + "/${name}")) [
                        ".build.lock"
                        "dist"
                        "node_modules"
                        "target"
                      ]
                    )
                  );
                };
              # 静的プラグインごとにフックのスクリプトのラッパーへPATHとして付与する追加のランタイム依存。
              staticPluginRuntimeInputs = {
                # SessionStartフックがマシンの情報の取得に使う。
                show-fastfetch = [ pkgs.fastfetch ];
              };
              # ビルド不要のプラグインをそのままパッケージ化する。
              mkStaticPlugin =
                pluginName:
                let
                  runtimeInputs = staticPluginRuntimeInputs.${pluginName} or [ ];
                in
                pkgs.stdenv.mkDerivation {
                  pname = "konoka-plugin-${pluginName}";
                  version = pluginVersionOf pluginName;
                  src = pluginSourceOf pluginName;
                  nativeBuildInputs = lib.optional (runtimeInputs != [ ]) pkgs.makeWrapper;
                  installPhase = ''
                    runHook preInstall
                    cp -r . $out
                    runHook postInstall
                  '';
                  # フックのスクリプトは外部コマンドをPATHから探すため、
                  # スクリプト本体は無改変のままラップしてランタイム依存をPATHとして付与する。
                  # PATHの末尾に足すので、
                  # ユーザの環境に同じコマンドがあればそちらが優先され、
                  # 無い環境でだけ同梱したものが使われる。
                  # `hooks/`には`hooks.json`もあるので、実行可能なファイルだけをラップする。
                  postInstall = lib.optionalString (runtimeInputs != [ ]) ''
                    for script in "$out"/hooks/*; do
                      if [ -f "$script" ] && [ -x "$script" ]; then
                        wrapProgram "$script" --suffix PATH : ${lib.makeBinPath runtimeInputs}
                      fi
                    done
                  '';
                };
              # npmプラグインごとにbinのラッパーへPATHとして付与する追加のランタイム依存。
              npmPluginRuntimeInputs = {
                # ステージされた差分のシンタックスハイライト表示に使う。
                commit = [ pkgs.delta ];
              };
              # TypeScript製ヘルパーをビルドしてdistを同梱する。
              mkNpmPlugin =
                pluginName:
                let
                  nodeModules = mkNodeModules (pluginDirOf pluginName);
                  runtimeInputs = [ nodejs ] ++ (npmPluginRuntimeInputs.${pluginName} or [ ]);
                in
                pkgs.stdenv.mkDerivation {
                  pname = "konoka-plugin-${pluginName}";
                  version = pluginVersionOf pluginName;
                  src = pluginSourceOf pluginName;
                  nativeBuildInputs = [
                    nodejs
                    pkgs.makeWrapper
                  ];
                  buildPhase = ''
                    runHook preBuild
                    ln -s ${nodeModules}/node_modules node_modules
                    npm run build
                    runHook postBuild
                  '';
                  installPhase = ''
                    runHook preInstall
                    rm node_modules
                    cp -r . $out
                    runHook postInstall
                  '';
                  # binのスクリプトはnodeなどの外部コマンドをPATHから探すため、
                  # スクリプト本体は無改変のままラップしてランタイム依存をPATHとして付与する。
                  postInstall = ''
                    if [ -d "$out/bin" ]; then
                      for script in "$out"/bin/*; do
                        wrapProgram "$script" --prefix PATH : ${lib.makeBinPath runtimeInputs}
                      done
                    fi
                  '';
                };
              # Rust製フックバイナリをビルドしてtarget/releaseに同梱する。
              mkRustPlugin =
                pluginName:
                pkgs.stdenv.mkDerivation {
                  pname = "konoka-plugin-${pluginName}";
                  version = pluginVersionOf pluginName;
                  src = pluginSourceOf pluginName;
                  cargoDeps = pkgs.rustPlatform.importCargoLock {
                    lockFile = pluginDirOf pluginName + "/Cargo.lock";
                  };
                  nativeBuildInputs = with pkgs; [
                    cargo
                    rustPlatform.cargoSetupHook
                    rustc
                  ];
                  # `.cargo/config.toml`の`target-cpu=native`はビルドしたマシンでのみ実行する前提の最適化だが、
                  # このパッケージはバイナリキャッシュ経由で別CPUのマシンにも配布され得るため、
                  # 最高優先度の`RUSTFLAGS`で汎用的なCPU水準に上書きする。
                  # x86_64はClaude Codeが動作する程度のCPUを前提としてx86-64-v3に抑える。
                  env.RUSTFLAGS =
                    if pkgs.stdenv.hostPlatform.isx86_64 then "-C target-cpu=x86-64-v3" else "-C target-cpu=generic";
                  buildPhase = ''
                    runHook preBuild
                    cargo build --release --frozen
                    runHook postBuild
                  '';
                  # hooks.jsonが参照するパスに合わせてバイナリだけをtarget/releaseへ残す。
                  # 巨大なtarget/を丸ごとstoreへ書き込んでから消すのは無駄なため、
                  # バイナリを配置した後にビルド生成物と`cargoSetupHook`の設定を取り除いてから、
                  # 残りのプラグイン一式を複製する。
                  installPhase = ''
                    runHook preInstall
                    install -Dm755 target/release/${pluginName} $out/target/release/${pluginName}
                    rm -rf .cargo target
                    cp -r . $out
                    runHook postInstall
                  '';
                };
            in
            lib.genAttrs staticPluginNames mkStaticPlugin
            // lib.genAttrs npmPluginNames mkNpmPlugin
            // lib.genAttrs rustPluginNames mkRustPlugin;

          # マーケットプレイス全体をビルド済みプラグインで構成したパッケージ。
          # `/plugin marketplace add <storeパス>`でそのまま利用できる。
          konoka-marketplace =
            let
              marketplace = lib.importJSON ./.claude-plugin/marketplace.json;
              marketplacePluginNames = lib.sort lib.lessThan (map (plugin: plugin.name) marketplace.plugins);
            in
            # plugins/のディレクトリ一覧とmarketplace.jsonの登録内容の齟齬を評価時に検出する。
            assert lib.assertMsg (
              marketplacePluginNames == pluginNames
            ) "marketplace.jsonのプラグイン一覧がplugins/のディレクトリ一覧と一致しません";
            pkgs.runCommand "konoka-${marketplace.metadata.version}" { } ''
              mkdir -p $out/.claude-plugin $out/plugins
              cp ${./.claude-plugin/marketplace.json} $out/.claude-plugin/marketplace.json
              ${lib.concatStrings (
                lib.mapAttrsToList (pluginName: plugin: ''
                  ln -s ${plugin} $out/plugins/${pluginName}
                '') pluginPackages
              )}
            '';

          agnix = pkgs.callPackage ./pkgs/agnix/package.nix { };

          agnixSrc = lib.fileset.toSource {
            root = ./.;
            fileset = lib.fileset.unions [
              ./.claude
              ./.claude-plugin
              ./.github
              ./plugins

              ./.agnix.toml
              ./AGENTS.md
              ./CLAUDE.md
            ];
          };
        in
        {
          treefmt.config = {
            projectRootFile = "flake.nix";
            programs = {
              actionlint.enable = true;
              deadnix.enable = true;
              nixfmt.enable = true;
              prettier.enable = true;
              shellcheck.enable = true;
              shfmt.enable = true;
              statix.enable = true;
              typos = {
                enable = true;
                # 綴りの誤りは報告するだけにして、書き換えさせない。
                # 固有名詞や識別子が別の語へ黙って書き換わると、
                # コーディングエージェントなどが変更に気付かず混乱する。
                # 報告を見て、本当の誤りなら手で直し、正しい表記なら_typos.tomlへ登録する。
                autoFix = false;
              };
              zizmor.enable = true;
            };
            settings.formatter = {
              editorconfig-checker = {
                command = pkgs.editorconfig-checker;
                includes = [ "*" ];
              };
              zizmor.options = [ "--pedantic" ];
            };
          };

          checks = {
            # home-managerモジュールを実際のhome-manager構成へ組み込んで、
            # 評価とビルドが通ることに加えて、
            # プラグインとスキルが実際に接続されていることを検証する。
            # 接続が空になってもビルド自体は成功し続けるため、
            # 内容を検証しないとモジュールが実質何も接続しなくなった退行を検出できない。
            home-manager-module =
              let
                homeConfiguration = inputs.home-manager.lib.homeManagerConfiguration {
                  inherit pkgs;
                  modules = [
                    inputs.self.homeModules.default
                    {
                      home = {
                        username = "konoka-test";
                        homeDirectory = "/home/konoka-test";
                        stateVersion = "26.11";
                      };
                      programs = {
                        claude-code.enable = true;
                        opencode.enable = true;
                      };
                      konoka = {
                        claude-code.enable = true;
                        opencode.enable = true;
                      };
                    }
                  ];
                };
                inherit (homeConfiguration.config.programs) claude-code opencode;
              in
              assert lib.assertMsg (
                (claude-code.settings.env.CLAUDE_CODE_PLUGIN_DIRS or "") != ""
              ) "konokaプラグインがCLAUDE_CODE_PLUGIN_DIRSへ接続されていません";
              assert lib.assertMsg (opencode.skills ? commit) "konokaのスキルがprograms.opencode.skillsへ展開されていません";
              pkgs.runCommand "home-manager-module" { nativeBuildInputs = [ pkgs.jq ]; } ''
                generation=${homeConfiguration.activationPackage}
                # OpenCode側: 代表スキルがホームへ展開されている。
                test -e "$generation/home-files/.config/opencode/skills/commit/SKILL.md"
                # Claude Code側: 代表プラグインのビルド済みパッケージが、
                # ホームへ展開される設定の`CLAUDE_CODE_PLUGIN_DIRS`に並んでいて、プラグインとして読める。
                jq --exit-status --arg plugin "${pluginPackages.commit}" \
                  '.env.CLAUDE_CODE_PLUGIN_DIRS | split(":") | any(. == $plugin)' \
                  "$generation/home-files/.claude/settings.json"
                test -e "${pluginPackages.commit}/.claude-plugin/plugin.json"
                # 同じプラグインを`~/.claude/skills/`にも置くと、
                # そちらが読み込めなかったプラグインとして表示されるので、置いていないことを確かめる。
                test ! -e "$generation/home-files/.claude/skills/commit"
                touch $out
              '';

            # allowed-toolsのMCPツール一覧は静的なSKILL.mdに重複して書かれているため、
            # 片方だけ更新して同期が漏れた状態を検出する。
            # 上流のMCPサーバにツールが追加されたことまでは検出しない。
            allowed-tools-sync =
              let
                relativePath = path: lib.removePrefix "${toString ./.}/" (toString path);
                # frontmatterだけを対象にして、本文のコード例などを拾わないようにする。
                # 行の書式には頼らず語で区切るので、YAMLのリスト形式で書かれていても拾える。
                mcpTools =
                  path:
                  let
                    frontmatter = builtins.head (lib.splitString "\n---\n" (builtins.readFile path));
                  in
                  lib.pipe frontmatter [
                    (builtins.split "[ ,\n]+")
                    (builtins.filter (word: builtins.isString word && lib.hasPrefix "mcp__" word))
                    (map (
                      name:
                      let
                        matched = builtins.match "mcp__(plugin_([^_]+)_)?([^_]+)__(.+)" name;
                      in
                      assert lib.assertMsg (matched != null) "${relativePath path}: MCPツール名を解釈できません: ${name}";
                      {
                        # ユーザスコープなどプラグインを経由しない名前は空文字列にする。
                        plugin = if builtins.elemAt matched 1 == null then "" else builtins.elemAt matched 1;
                        server = builtins.elemAt matched 2;
                        tool = builtins.elemAt matched 3;
                      }
                    ))
                  ];
                toolNames = tools: lib.sort builtins.lessThan (map (t: t.tool) tools);
                # MCPツールを許可するスキルを自動で集めて、対象の追加漏れを防ぐ。
                skills = builtins.filter (path: baseNameOf path == "SKILL.md" && mcpTools path != [ ]) (
                  lib.filesystem.listFilesRecursive ./plugins
                );
                # サーバ名から、そのサーバを`.mcp.json`で提供するkonokaのプラグイン名の一覧を求める。
                pluginsProviding =
                  server:
                  builtins.filter (
                    pluginName:
                    let
                      mcpJson = ./plugins/${pluginName}/.mcp.json;
                    in
                    builtins.pathExists mcpJson && (lib.importJSON mcpJson).mcpServers ? ${server}
                  ) (lib.attrNames (builtins.readDir ./plugins));
                # 同じサーバは以下の全ての名前で許可する。
                # ユーザスコープの定義がプラグインの定義より優先されて名前が変わるため。
                expectedPlugins =
                  server:
                  lib.sort builtins.lessThan (
                    [
                      # 接頭辞のない名前。
                      ""
                      # home-managerが生成するプラグインのマニフェスト名。
                      "hm"
                    ]
                    ++ pluginsProviding server
                  );
                # 失敗メッセージから修正箇所が分かるように、期待する一覧に対する過不足を文字列にする。
                describeDiff =
                  expected: actual:
                  "不足: [${toString (lib.subtractLists actual expected)}] 余分: [${toString (lib.subtractLists expected actual)}]";
                showPlugin = plugin: if plugin == "" then "接頭辞なし" else plugin;
                assertServers =
                  path:
                  lib.all
                    (
                      server:
                      let
                        byPlugin = lib.groupBy (t: t.plugin) server.tools;
                        plugins = lib.attrNames byPlugin;
                        reference = builtins.head plugins;
                      in
                      assert lib.assertMsg (plugins == expectedPlugins server.name)
                        "${relativePath path}: ${server.name}を許可する名前の接頭辞に過不足があります。${describeDiff (map showPlugin (expectedPlugins server.name)) (map showPlugin plugins)}";
                      lib.all (
                        plugin:
                        lib.assertMsg (toolNames byPlugin.${plugin} == toolNames byPlugin.${reference})
                          "${relativePath path}: ${server.name}のツール一覧が${showPlugin reference}と${showPlugin plugin}で異なります。${
                            describeDiff (toolNames byPlugin.${reference}) (toolNames byPlugin.${plugin})
                          }"
                      ) plugins
                    )
                    (
                      lib.mapAttrsToList (name: tools: { inherit name tools; }) (
                        lib.groupBy (t: t.server) (mcpTools path)
                      )
                    );
                # 読み取り専用ではないGitHub MCPのツールのうち、スキルが手順で使うために許可するもの。
                # ここに無いスキルは読み取り専用ツールだけを許可する。
                githubWriteTools = {
                  "plugins/pr/skills/pr/SKILL.md" = [
                    "create_pull_request"
                    "issue_write"
                  ];
                };
                githubTools =
                  path: toolNames (builtins.filter (t: t.plugin == "" && t.server == "github") (mcpTools path));
                githubReadTools =
                  path: lib.subtractLists (githubWriteTools.${relativePath path} or [ ]) (githubTools path);
                githubSkills = builtins.filter (path: githubTools path != [ ]) skills;
              in
              # 抽出が空になったまま成功しないように、対象が見つかっていることを確かめる。
              assert lib.assertMsg (githubSkills != [ ]) "GitHub MCPのツールを許可するスキルが見つかりません";
              assert lib.all (
                path:
                let
                  missing = lib.subtractLists (githubTools path) (githubWriteTools.${relativePath path} or [ ]);
                in
                lib.assertMsg (
                  missing == [ ]
                ) "${relativePath path}: 許可するはずのGitHub MCPの書き込みツールがありません: [${toString missing}]"
              ) githubSkills;
              assert lib.assertMsg (lib.all (rel: builtins.elem rel (map relativePath githubSkills)) (
                lib.attrNames githubWriteTools
              )) "githubWriteToolsにGitHub MCPのツールを許可しないスキルがあります";
              assert lib.all assertServers skills;
              assert lib.all (
                path:
                lib.assertMsg (githubReadTools path == githubReadTools (builtins.head githubSkills))
                  "${relativePath path}: GitHub MCPの読み取り専用ツールの一覧が${relativePath (builtins.head githubSkills)}と一致しません。${describeDiff (githubReadTools (builtins.head githubSkills)) (githubReadTools path)}"
              ) githubSkills;
              pkgs.runCommand "allowed-tools-sync" { } "touch $out";

            # プラグインはそれぞれ単独でインストールされ、
            # プラグインのディレクトリの外にあるファイルは参照できないため、
            # 共通のコードは同じ内容のファイルを各プラグインに重複して置いている。
            # 片方だけ更新して内容がずれた状態を検出する。
            duplicated-files-sync =
              let
                # 置いている全てのnpmプラグインで同じ内容であるべきファイルの、
                # プラグインのディレクトリからの相対パス。
                duplicatedFiles = [
                  "lib/node-compile-cache.bash"
                  "src/get-editor.ts"
                  "src/positive-int.ts"
                  "src/work-directory.ts"
                  "test/fake-command.ts"
                  "test/get-editor.test.ts"
                  "test/work-directory.test.ts"
                ];
                pathIn = file: pluginName: pluginDirOf pluginName + "/${file}";
                pluginsHaving =
                  file: builtins.filter (pluginName: builtins.pathExists (pathIn file pluginName)) npmPluginNames;
                assertSynced =
                  file:
                  let
                    plugins = pluginsHaving file;
                    reference = builtins.head plugins;
                  in
                  # ファイルの移動や削除で比較の対象が無くなったまま成功しないように、
                  # 複数のプラグインに置かれていることを確かめる。
                  assert lib.assertMsg (
                    builtins.length plugins >= 2
                  ) "${file}を置いているプラグインが2つ未満です: [${toString plugins}]";
                  lib.all (
                    pluginName:
                    lib.assertMsg (
                      builtins.readFile (pathIn file pluginName) == builtins.readFile (pathIn file reference)
                    ) "plugins/${pluginName}/${file}の内容がplugins/${reference}/${file}と一致しません"
                  ) plugins;
              in
              assert lib.all assertSynced duplicatedFiles;
              pkgs.runCommand "duplicated-files-sync" { } "touch $out";

            lint-agnix =
              pkgs.runCommand "lint-agnix"
                {
                  nativeBuildInputs = [ agnix ];
                }
                ''
                  cp -r ${agnixSrc}/. .
                  agnix --strict
                  touch $out
                '';
          }
          // pluginNpmChecks
          // pluginRustChecks
          # プラグインパッケージのビルドもチェック対象に含める。
          // lib.mapAttrs' (pluginName: lib.nameValuePair "package-${pluginName}") (
            pluginPackages // { konoka = konoka-marketplace; }
          );

          packages = {
            # flake.lockの管理バージョンをre-exportすることで安定した利用を促進。
            inherit (pkgs)
              nix-fast-build
              ;
            default = konoka-marketplace;
          }
          // pluginPackages;

          devShells.default = pkgs.mkShell {
            buildInputs = with pkgs; [
              # treefmtで指定したプログラムの単体版。
              actionlint
              deadnix
              editorconfig-checker
              nixfmt
              prettier
              shellcheck
              shfmt
              statix
              typos
              zizmor

              # nixの関連ツール。
              nix-fast-build

              # Node.js
              nodejs

              # Rust toolchain (rm-to-trashのフックバイナリ用)
              cargo
              clippy
              rust-analyzer
              rustc
              rustfmt

              # AIコーディングアシスタント設定のリンター。
              agnix
            ];
          };
        };
    };

  nixConfig = {
    extra-substituters = [
      "https://cache.nixos.org/"
      "https://niks3-public.ncaq.net/"
      "https://ncaq.cachix.org/"
      "https://nix-community.cachix.org/"
    ];
    extra-trusted-public-keys = [
      "cache.nixos.org-1:6NCHdD59X431o0gWypbMrAURkbJ16ZPMQFGspcDShjY="
      "niks3-public.ncaq.net-1:e/B9GomqDchMBmx3IW/TMQDF8sjUCQzEofKhpehXl04="
      "ncaq.cachix.org-1:XF346GXI2n77SB5Yzqwhdfo7r0nFcZBaHsiiMOEljiE="
      "nix-community.cachix.org-1:mB9FSh9qf2dCimDSUo8Zy7bkq5CX+/rkCWyvRCYg3Fs="
    ];
  };
}
