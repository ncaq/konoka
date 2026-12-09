---
name: template-haskell
description: Distinguish mkName and newName in Template Haskell. Use mkName to capture existing names and newName for fresh non-colliding names. Register files read at compile time with addDependentFile so that GHC recompiles when they change. Use when writing or reviewing Template Haskell code that generates names or reads files at compile time.
user-invocable: false
---

# Template Haskell

## `mkName`と`newName`の使い分け

[template-haskell](https://hackage.haskell.org/package/template-haskell)で名前を作るときは、
既にスコープにある名前をキャプチャして参照する必要がある場合だけ`mkName`を使います。
それ以外の場合は、衝突しない新しい名前を生成する安全な`newName`を使います。

## コンパイル時に読むファイルを依存として登録する

Template Haskellの中で`runIO`を使ってファイルを読み、
その内容からコードを生成する場合は、
読んだファイルを`addDependentFile`で依存として登録します。
登録しないと、ファイルの内容が変わってもGHCはモジュールを再コンパイルせず、
古い内容から生成したコードが残ります。

`addDependentFile`は`Language.Haskell.TH`からは再exportされていないので、
`Language.Haskell.TH.Syntax`からimportします。

```haskell
import Language.Haskell.TH (Exp, Q, runIO)
import Language.Haskell.TH.Syntax (addDependentFile, lift)

embedTextFile :: FilePath -> Q Exp
embedTextFile path = do
  addDependentFile path
  content <- runIO $ readFile path
  lift content
```

### ディレクトリの中身を列挙する場合

`addDependentFile`にディレクトリを渡すことはできず、コンパイルエラーになります。
ディレクトリの中身を列挙してコードを生成する場合は、
見つけたファイルを1つずつ登録します。

```haskell
embedTextDir :: FilePath -> Q Exp
embedTextDir dir = do
  names <- runIO $ sort <$> listDirectory dir
  let paths = (dir </>) <$> names
  traverse_ addDependentFile paths
  contents <- runIO $ traverse readFile paths
  lift $ zip names contents
```

ファイルを1つずつ登録しても、
ディレクトリに新しく追加されたファイルは検出できません。
GHCは登録されたファイルの内容の変化は調べますが、
ディレクトリにファイルが増えたことは調べないからです。
ファイルを追加した後に生成結果へ反映させるには、
スプライスを書いたモジュールの内容を変えるか、
ビルドの成果物を消して再ビルドします。
GHCは再コンパイルの要否をタイムスタンプではなく内容で判定するので、
`touch`するだけでは再コンパイルされません。

sandwich-discoverの`#insert_test_imports`のように、
同じディレクトリの列挙からimportを書き込むプリプロセッサを組み合わせている場合は、
モジュールを追加するとimportが変わるので、
スプライスを書いたモジュールも再コンパイルされます。
sandwichの`getSpecFromFolder`をsandwich-discoverと一緒に使っている場合に、
テストモジュールを追加しても古いテストの一覧が残ることはありません。
