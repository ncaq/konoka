---
name: module-split
description: Split Haskell code into small modules, with one module per validated type, exception types in dedicated modules separate from the code that throws them, and pure logic separate from IO. Use when creating Haskell modules, defining exception types or validated newtypes, or reviewing module structure.
user-invocable: false
---

# モジュールを細かく分ける

モジュールはなるべく細かく分割してください。
1つのモジュールに複数の関心ごとを詰め込むと、
importから依存関係が読み取れなくなり、
変更したときの再コンパイルの範囲も広がるためです。

## 検証済みの型は型ごとに1つのモジュールにする

スマートコンストラクタで検証した値だけを持つ型は、
型ごとに1つのモジュールにします。
例えば`RemoteUrl`、`WorktreePath`、`BranchName`のそれぞれにモジュールを作ります。

Haskellでコンストラクタを隠せる単位はモジュールです。
複数の型を同じモジュールに置くと、
そのモジュールの中の関数は他の型の検証を迂回して値を作れてしまいます。
コンストラクタはexportせず、
検証する関数だけをexportします。
exportの方針は[haskell-tasuke:export](../export/SKILL.md)に書いています。

## 例外型は専用のモジュールに置く

`Exception`のインスタンスを持つ例外型は、
それを投げる処理のモジュールに同居させず、
`Failure`のような専用のモジュールに置きます。

例外を捕まえる側やテストは、
例外型だけをimportすればよく、
投げる処理のモジュールに依存せずに済みます。
複数のモジュールから同じ例外型を投げることもできます。
例外型の数が少なければ1つのモジュールにまとめて構いません。
循環importが起きる場合は、例外型のモジュールを分けて解消します。

## 純粋な部分とIOの部分を分ける

環境変数からの設定の組み立てや、
外部コマンドの出力のパースのような純粋な部分は、
IOを行う部分とは別のモジュールにします。
純粋なモジュールは外部の環境を用意せずにテストできます。

テストもテスト対象のモジュールごとに分けます。
テストモジュールの名前は[haskell-tasuke:test-module-name](../test-module-name/SKILL.md)に従います。
