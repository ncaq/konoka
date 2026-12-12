# F#アナライザーの導入

F#のプロジェクトへアナライザーをリントとして導入する手順と、
FSACの診断をリントで再現する方法、
導入で踏みやすい落とし穴をまとめます。

パッケージの版はここに書かないので、
導入する時点の最新を調べて指定してください。

## 目次

- [全プロジェクトへパッケージを入れる](#全プロジェクトへパッケージを入れる)
- [CLIへ渡すフラグ](#cliへ渡すフラグ)
- [全プロジェクトをまとめて解析する入口](#全プロジェクトをまとめて解析する入口)
- [FSACの診断をリントで再現する](#fsacの診断をリントで再現する)
- [FSharp.Coreの版を固定する](#fsharpcoreの版を固定する)
- [Nixでビルドする場合](#nixでビルドする場合)

## 全プロジェクトへパッケージを入れる

`Directory.Build.props`に書くと、
その下にある全てのプロジェクトへ一括で入ります。
プロジェクトを足した時の入れ忘れが起きません。

```xml
<ItemGroup>
  <!-- AnalyzeFSharpProjectターゲットを提供するMSBuildのアダプタ。 -->
  <PackageReference Include="FSharp.Analyzers.Build" Version="...">
    <PrivateAssets>all</PrivateAssets>
    <IncludeAssets>build</IncludeAssets>
  </PackageReference>
  <!--
    ルール集。
    GeneratePathPropertyでパッケージの場所を指す$(Pkg...)のプロパティを作らせて、
    CLIへ渡すフラグから参照する。
  -->
  <PackageReference Include="G-Research.FSharp.Analyzers" Version="...">
    <PrivateAssets>all</PrivateAssets>
    <IncludeAssets>analyzers</IncludeAssets>
    <GeneratePathProperty>true</GeneratePathProperty>
  </PackageReference>
  <PackageReference Include="Ionide.Analyzers" Version="...">
    <PrivateAssets>all</PrivateAssets>
    <IncludeAssets>analyzers</IncludeAssets>
    <GeneratePathProperty>true</GeneratePathProperty>
  </PackageReference>
</ItemGroup>
```

CLIの`fsharp-analyzers`はdotnetのツールとして別に用意します。
`AnalyzeFSharpProject`は`dotnet fsharp-analyzers`を起動します。

## CLIへ渡すフラグ

CLIへ渡すフラグは`FSharpAnalyzersOtherFlags`プロパティに書きます。

```xml
<PropertyGroup>
  <FSharpAnalyzersOtherFlags>--analyzers-path "$(PkgG-Research_FSharp_Analyzers)/analyzers/dotnet/fs" --analyzers-path "$(PkgIonide_Analyzers)/analyzers/dotnet/fs" --exclude-files "**/obj/**" --treat-as-error "*" --configuration $(Configuration)</FSharpAnalyzersOtherFlags>
</PropertyGroup>
```

- `Directory.Build.props`ではなく`Directory.Build.targets`に書きます。
  `$(Pkg...)`のプロパティはNuGetが生成する`nuget.g.props`で定義され、
  `Directory.Build.props`の評価の時点ではまだ見えないためです。
- 値はそのまま実行するコマンドに埋め込まれるので、途中で改行すると壊れます。
  長くて分けたいときは、
  `<FSharpAnalyzersOtherFlags>$(FSharpAnalyzersOtherFlags) --exclude-files ...</FSharpAnalyzersOtherFlags>`
  のように同じプロパティへの追記を重ねます。
- `--treat-as-error "*"`で、重大度を問わず全ての診断をエラーにします。
  重大度がHintやInfoの診断はMSBuildの警告の書式で出力されないので、
  `-warnaserror`を付けても失敗へ昇格されず、統合チェックを素通りしてしまうためです。
- `--exclude-files "**/obj/**"`で、
  `AssemblyInfo.fs`のような自動生成のソースを解析から外します。
  テストのフレームワークがパッケージからコンパイル対象へソースを注入する場合は、
  そのパッケージの置き場所も外します。
  置き場所は環境で変わるので、`"**/xunit.v3.core*/**"`のようにパッケージ名で指定します。
- `--configuration $(Configuration)`で、
  MSBuildで指定した構成をCLIへ引き渡します。
  CLIは別のプロセスなのでMSBuildのグローバルプロパティを引き継がず、
  指定しないとDebugの構成を解析します。

## 全プロジェクトをまとめて解析する入口

ソリューションファイルがあれば、
`dotnet msbuild <ソリューションファイル> /t:AnalyzeFSharpProject`で全プロジェクトを解析できます。
ソリューションファイルが無い場合や、解析の対象を絞りたい場合は、
対象をglobで集める入口のプロジェクトを作ります。
対象を手で列挙しないので、プロジェクトを足した時の更新漏れが起きません。

```xml
<!-- lint.proj -->
<Project>
  <ItemGroup>
    <ProjectToAnalyze Include="src/**/*.fsproj" />
    <ProjectToAnalyze Include="test/**/*.fsproj" />
  </ItemGroup>
  <Target Name="AnalyzeFSharpProject">
    <!--
      MSBuildタスクは対象が空でも成功するため、
      globが1件も一致しない状態を全て解析したと誤認しないように失敗させる。
    -->
    <Error
      Condition="'@(ProjectToAnalyze)' == ''"
      Text="リント対象のfsprojが1件も見つかりません。" />
    <!--
      復元されていないプロジェクトにはFSharp.Analyzers.Buildのターゲットが読み込まれないため、
      解析の前に対象を全て復元する。
      復元は評価結果を書き換えるので、
      別のグローバルプロパティを渡して解析とは別の評価で走らせる。
    -->
    <MSBuild
      Projects="@(ProjectToAnalyze)"
      Targets="Restore"
      Properties="LintRestoring=true"
      BuildInParallel="true" />
    <MSBuild
      Projects="@(ProjectToAnalyze)"
      Targets="AnalyzeFSharpProject"
      BuildInParallel="true" />
  </Target>
</Project>
```

```console
dotnet msbuild lint.proj /t:AnalyzeFSharpProject -warnaserror -m
```

## FSACの診断をリントで再現する

FSACはLSPサーバでバッチ実行の手段を持たないので、
FSACがエディタに出す診断はそのままではCIで検査できません。
FSACはFCS(F#のコンパイラサービス)の`FSharp.Compiler.EditorServices`のAPIで検出しているので、
同じAPIをFSharp.Analyzers.SDKのアナライザーから呼べば、CLIのリントとして同じ検出を再現できます。

診断コードはFSACのものへ揃えて、エディタの表示と突き合わせられるようにします。
重大度もFSACと同じHintにします。
`--treat-as-error "*"`を渡していれば、Hintでもリントは落ちます。

```fsharp
module MyApp.Analyzers.EditorServiceAnalyzer

open System
open FSharp.Analyzers.SDK
open FSharp.Compiler.EditorServices
open FSharp.Compiler.Text

[<Literal>]
let private helpUri = "https://github.com/ionide/FsAutoComplete"

/// EditorServicesのAPIが要求する行の取得関数。
/// APIへ渡す行番号は1始まりで、SourceTextの行のインデックスは0始まり。
let private getSourceLineStr (ctx: CliContext) (lineNumber: int) : string =
    ctx.SourceText.GetLineString(lineNumber - 1)

let private toMessage (analyzerType: string) (code: string) (message: string) (range: range) : Message =
    { Type = analyzerType
      Message = message
      Code = code
      Severity = Severity.Hint
      Range = range
      Fixes = [] }

[<CliAnalyzer("UnusedOpensAnalyzer", "Detects unused open statements like FSAC does in editors.", helpUri)>]
let unusedOpensAnalyzer (ctx: CliContext) =
    async {
        let! unusedOpens = UnusedOpens.getUnusedOpens (ctx.CheckFileResults, getSourceLineStr ctx)

        return
            unusedOpens
            |> List.map (toMessage "UnusedOpens analyzer" "FSAC0001" "Unused open statement")
    }

[<CliAnalyzer("SimplifyNamesAnalyzer", "Detects redundant qualifiers like FSAC does in editors.", helpUri)>]
let simplifyNamesAnalyzer (ctx: CliContext) =
    async {
        let! simplifiableNames = SimplifyNames.getSimplifiableNames (ctx.CheckFileResults, getSourceLineStr ctx)

        return
            simplifiableNames
            |> Seq.map (fun simplifiable ->
                toMessage
                    "SimplifyNames analyzer"
                    "FSAC0002"
                    $"This qualifier is redundant: %s{simplifiable.RelativeName}"
                    simplifiable.Range)
            |> Seq.toList
    }

[<CliAnalyzer("UnusedDeclarationsAnalyzer", "Detects unused declarations like FSAC does in editors.", helpUri)>]
let unusedDeclarationsAnalyzer (ctx: CliContext) =
    async {
        let isScriptFile = ctx.FileName.EndsWith(".fsx", StringComparison.Ordinal)
        let! unusedDeclarations = UnusedDeclarations.getUnusedDeclarations (ctx.CheckFileResults, isScriptFile)

        return
            unusedDeclarations
            |> Seq.map (toMessage "UnusedDeclarations analyzer" "FSAC0003" "This value is unused")
            |> Seq.toList
    }
```

自作のアナライザーのプロジェクトは以下のようにします。

- `FSharp.Analyzers.SDK`を`ExcludeAssets="runtime"`で参照します。
  アナライザーはCLIが読み込んだSDKとFCSの上で実行されるので、
  実行時のアセンブリを出力へコピーしません。
- CLIの`fsharp-analyzers`の版は、
  このプロジェクトが参照する`FSharp.Analyzers.SDK`の版と一致させます。
- `FSharpAnalyzersOtherFlags`の`--analyzers-path`へ、
  このプロジェクトのビルドの出力先を足します。
  出力先の`TargetFramework`の部分は、
  プロジェクトの`TargetFramework`と共通のプロパティから組み立てて、二重管理を避けます。
- 解析の前にこのプロジェクトがビルドされている必要があるので、
  `Directory.Build.targets`で解析の前にビルドを差し込みます。
  `AnalyzeFSharpProject`は`Build`に依存しないので、
  差し込まないとアナライザーを読み込めないか、古いビルドのアナライザーで解析してしまいます。

```xml
<Target Name="BuildMyAnalyzers" BeforeTargets="_AnalyzeFSharpProject">
  <MSBuild
    Projects="$(MSBuildThisFileDirectory)src/MyApp.Analyzers/MyApp.Analyzers.fsproj"
    Targets="Restore"
    Properties="LintRestoring=true" />
  <MSBuild
    Projects="$(MSBuildThisFileDirectory)src/MyApp.Analyzers/MyApp.Analyzers.fsproj"
    Targets="Build" />
</Target>
```

このプロジェクトはどのプロジェクトからも参照されず、
`dotnet build`や`dotnet test`では復元されないので、
ビルドの前に復元も済ませます。

## FSharp.Coreの版を固定する

FSharp.Analyzers.SDKとFCSは、FSharp.Coreの版の完全一致を要求します。
.NET SDKによるFSharp.Coreの暗黙の参照は、.NET SDKのパッチ版ごとに異なる版を束ねているので、
暗黙の参照のままでは.NET SDKを上げただけで版がずれます。
版がずれると版の範囲の外を示すNU1608が出て、
警告をエラーとして扱う設定では復元が失敗します。

全プロジェクトでFSharp.Coreを明示的に同じ版へ固定します。

```xml
<!-- Directory.Build.props -->
<PropertyGroup>
  <FSharpCoreVersion>...</FSharpCoreVersion>
  <DisableImplicitFSharpCoreReference>true</DisableImplicitFSharpCoreReference>
</PropertyGroup>
<ItemGroup>
  <PackageReference Include="FSharp.Core" Version="$(FSharpCoreVersion)" />
</ItemGroup>
```

自作のアナライザーのプロジェクトでは、
共通の参照へ完全一致の範囲指定と、実行時のアセンブリをコピーしない指定だけを上書きします。

```xml
<PackageReference Update="FSharp.Core" Version="[$(FSharpCoreVersion)]" ExcludeAssets="runtime" />
```

固定する版は、`FSharp.Analyzers.SDK`のnuspecが依存として要求する版です。
nuspecは`https://api.nuget.org/v3-flatcontainer/fsharp.analyzers.sdk/<SDKの版>/fsharp.analyzers.sdk.nuspec`で読めます。
FSharp.Coreだけを単独で上げると復元が失敗するので、
SDKを上げる時に一緒に上げます。
Renovateなどの依存の自動更新では、FSharp.Coreの単独の更新を無効にします。

## Nixでビルドする場合

nixpkgsの`buildDotnetModule`でビルドするプロジェクトでは、以下にも気を付けます。

- リントを統合チェックに含めるには、
  `doCheck = true`にしてテストに続く`postCheck`でリントを実行します。
  構成は`-p:Configuration="$dotnetBuildType"`でビルドと揃え、
  並列数は`-maxcpucount:"$NIX_BUILD_CORES"`でNixが割り当てたコア数へ揃えます。
  復元は`configurePhase`がRuntimeIdentifier付きで済ませていて、
  リントの中でRuntimeIdentifier無しで復元し直すと`installPhase`が使う結果を上書きしてしまいます。
  リントの中の復元は、入口の復元と、
  `BuildMyAnalyzers`での自作のアナライザーのプロジェクトの復元の2箇所です。
  両方のMSBuildタスクに`Condition="'$(SkipLintRestore)' != 'true'"`のような条件を付けて、
  `postCheck`では`-p:SkipLintRestore=true`で飛ばします。
  コマンドラインで渡したプロパティは、入口が呼ぶ各プロジェクトにも引き継がれます。
- 自作のアナライザーのプロジェクトは配布物ではありませんが、
  `projectFile`に含めます。
  含めないと`fetch-deps`がそのNuGetの依存をロックファイルへ書かず、
  サンドボックスの中で復元できません。
- CLIの`fsharp-analyzers`がnixpkgsに無ければ、
  `buildDotnetGlobalTool`でNuGetのパッケージからパッケージにします。
  `dotnet fsharp-analyzers`はPATH上の`dotnet-fsharp-analyzers`へ解決されるので、
  その名前の別名も置きます。
  ツールのパッケージは`fetch-deps`の対象にならないので、
  hashは別に管理します。
  版はロックファイルに記録された`FSharp.Analyzers.SDK`の版から導いて、二重管理を避けます。
- `DisableImplicitLibraryPacksFolder`を`true`にします。
  .NET SDKは束ねたFSharp.Coreをlibrary-packsのローカルのフィードに置いていて、
  `fetch-deps`はローカルのフィードから復元されたパッケージをロックファイルへ書きません。
  固定した版がたまたま束ねられた版と一致するとロックファイルからFSharp.Coreが抜け落ち、
  パッチ版の違う.NET SDKでビルドする環境ではサンドボックスの中で復元が失敗します。
