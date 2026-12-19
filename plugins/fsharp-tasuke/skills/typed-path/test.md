# テストで使う型の付いたパス

[SKILL.md](./SKILL.md)の`Paths`モジュールを通して、テストが使うパスを作ります。

## 一時ディレクトリ

```fsharp
/// テストの間だけ存在する一時ディレクトリ。
/// 相対パスと中身の組を受け取って、その通りのファイルを置いた状態で作る。
/// `use`で受けると、スコープを抜ける時に中身ごと消える。
type TemporaryDirectory(files: (string * string) list) =
    let path =
        DirectoryPath.GetTemp()
        + Paths.parseRelativeDirectory (Path.GetRandomFileName())

    do
        path.Create()

        for name, content in files do
            let file = path + Paths.parseRelativeFile name
            file.ParentDirectory.Create()
            File.WriteAllText(file.PathExport, content)

    /// 一時ディレクトリのパス。
    member _.Path: IAbsoluteDirectoryPath = path

    /// 一時ディレクトリの下のファイルのパス。
    member _.File(name: string) : IAbsoluteFilePath = path + Paths.parseRelativeFile name

    /// 一時ディレクトリの下のディレクトリのパス。
    member _.Directory(name: string) : IAbsoluteDirectoryPath =
        path + Paths.parseRelativeDirectory name

    interface IDisposable with
        member _.Dispose() = path.Delete(recursive = true)
```

```fsharp
use directory =
    new TemporaryDirectory([ "config/settings.json", "{}"; "README.md", "説明\n" ])

let settings = directory.File "config/settings.json"
```

## 実在しないパス

文字列を読むだけの関数が、失敗の報告のために出どころのパスを受け取ることがあります。
そのテストには、読み書きをしない実在しないパスを渡します。

```fsharp
/// 読み書きはせず、失敗の報告にどのファイルなのかを添えるためだけに渡すパス。
let fakeFile (name: string) : IAbsoluteFilePath =
    DirectoryPath.GetTemp() + Paths.parseRelativeFile name
```

## 読み込みの境界のテスト

利用者が渡すパスは、プログラムの中で組み立てる相対パスと違って`..`を含められます。
カレントディレクトリを基準に解決されることを確かめます。

```fsharp
[<Fact>]
let ``利用者が渡した遡る相対パスはカレントディレクトリを基準に解決される`` () =
    Assert.Equal(
        DirectoryPath.GetCurrent().ParentDirectory + Paths.parseRelativeFile "x.md",
        Paths.resolveFile "../x.md"
    )
```
