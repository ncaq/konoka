---
name: typed-path
description: Hold file system paths in F# as Singulink.IO.FileSystem types that distinguish absolute from relative and file from directory, and join them with the typed + operator instead of strings and Path.Combine. Use when writing or reviewing F# code that builds, parses, or passes file system paths.
user-invocable: false
---

# ファイルシステムのパスは型で持つ

F#でファイルシステムのパスを扱うときは、`string`ではなく、
[Singulink.IO.FileSystem](https://github.com/Singulink/Singulink.IO.FileSystem)の型で持ってください。
絶対パスか相対パスか、ファイルかディレクトリかを、
`IAbsoluteDirectoryPath`や`IRelativeFilePath`のような型で区別します。

`string`のパスは、
絶対と相対の区別もファイルとディレクトリの区別も型に出ません。
基準のディレクトリを足し忘れた相対パスや、
ファイルのパスへさらにパスを足す誤りが、実行するまで分かりません。

Singulink.IO.FileSystemがまだ依存関係に無いことは、
`string`で済ませる理由にしません。
fsprojの`PackageReference`に追加してください。

## 結合は`Path.Combine`ではなく型の付いた`+`で書く

`System.IO.Path.Combine`は、
右辺に絶対パスを渡すと左辺を黙って捨てて、右辺を返します。
Singulinkの`+`は`IAbsoluteDirectoryPath + IRelativeFilePath`のように型の合う組だけを受け付けるので、
右辺へ絶対パスを渡す誤りや、ファイルへパスを足す誤りはコンパイルで止まります。

```fsharp
let settingsFile (root: IAbsoluteDirectoryPath) : IAbsoluteFilePath =
    root + Paths.parseRelativeFile "config/settings.json"
```

## 文字列からの読み込みは1つのモジュールに集める

文字列からパスへの読み込みは、1つのモジュールの関数だけを通します。
読み込みのオプションと、どこで絶対パスへ解決するかを揃えるためです。

プログラムの中で組み立てる相対パスは、
`PathOptions.NoNavigation`を付けて`.`と`..`を拒否します。
`..`を許すと、ディレクトリへ相対パスを足した結果がそのディレクトリの外を指せてしまいます。
拒否しておけば、ディレクトリへ相対パスを足した結果は、
パスの文字列の上ではそのディレクトリの外を指さなくなります。
ファイルシステムは見ないので、
途中にシンボリックリンクがあれば実体はディレクトリの外にありえます。
信頼できない入力から作るパスでは、
リンクを解決した後の実体が基準のディレクトリの下にあることを別に確かめます。
`PathOptions.NoUnfriendlyNames`は読み込みの既定のオプションなので、
`NoNavigation`を足すときに既定の検査を落とさないように一緒に指定します。

利用者がコマンドライン引数や環境変数で渡すパスは`..`を含んでよいので、
受け取った所でカレントディレクトリを基準に絶対パスへ解決します。
プログラムの中を流れるのは、
その絶対パスと、`.`と`..`を持たない相対パスだけになります。

```fsharp
module MyApp.Paths

open Singulink.IO

/// 相対パスの読み込みのオプション。既定の検査に`.`と`..`の拒否を足す。
let private relativeOptions: PathOptions =
    PathOptions.NoUnfriendlyNames ||| PathOptions.NoNavigation

/// 相対のファイルパスを読む。
/// 絶対パスや`.`と`..`を含むもの、ディレクトリの形のものはArgumentExceptionになる。
let parseRelativeFile (path: string) : IRelativeFilePath =
    FilePath.ParseRelative(path, relativeOptions)

/// 相対のディレクトリパスを読む。失敗の条件はparseRelativeFileと同じ。
let parseRelativeDirectory (path: string) : IRelativeDirectoryPath =
    DirectoryPath.ParseRelative(path, relativeOptions)

/// 利用者が渡したファイルのパスを絶対パスにする。
/// 相対パスはカレントディレクトリを基準に解決する。
let resolveFile (path: string) : IAbsoluteFilePath =
    match FilePath.Parse path with
    | :? IAbsoluteFilePath as absolute -> absolute
    | :? IRelativeFilePath as relative -> DirectoryPath.GetCurrent() + relative
    | parsed -> invalidArg (nameof path) $"絶対パスとも相対パスとも読めません: %s{parsed.PathDisplay}"
```

## 文字列へ戻すとき

.NETのファイル操作のAPIへ渡すときは、
絶対パスの`PathExport`を使います。
人に見せるメッセージには`PathDisplay`を使います。
`PathDisplay`は表示のための値で、ファイルシステムへのアクセスには使いません。

```fsharp
let content = File.ReadAllText settings.PathExport
printfn $"%s{settings.PathDisplay}を読みました"
```
