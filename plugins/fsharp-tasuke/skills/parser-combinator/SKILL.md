---
name: parser-combinator
description: Check, extract, and rewrite the shape of strings in F# with XParsec parser combinators instead of regular expressions. Use when writing or reviewing F# code that matches, extracts, or replaces patterns in text.
user-invocable: false
---

# 文字列の形の判定と書き換えはパーサコンビネータで書く

F#で文字列の形を判定したり、
文字列から値を取り出したり書き換えたりするときは、
正規表現(`System.Text.RegularExpressions.Regex`)ではなく、
パーサコンビネータの[XParsec](https://roboz0r.github.io/XParsec/)で書いてください。

正規表現は量指定子と先読みと行頭行末の指定が1行に詰まって読みにくく、
部品に名前を付けて使い回すこともできません。
パーサコンビネータなら、
「改行を跨がない空白」や「行の残り」のような部品をF#の値として名前を付けて定義し、
それらを組み合わせて大きなパーサを作れます。
取り出した値もパーサの結果として型の付いたまま受け取れます。

XParsecがまだ依存関係に無いことは、正規表現で済ませる理由にしません。
fsprojの`PackageReference`に追加してください。
プロジェクトが既に[FParsec](https://www.quanttec.com/fparsec/)を使っている場合は、
そちらに合わせて構いません。

## 対象

以下のような処理はパーサで書きます。

- 外部のコマンドの出力や文書の行のように、決まった形を持つテキストの判定や切り出し。
- 文書の中から決まった形の箇所を探して、置き換えたり取り除いたりする処理。

以下は対象外です。

- 固定の文字列の検索や比較のように、
  `String.StartsWith`や`String.Contains`などの既存のメソッドだけで済む処理。
- JSONやHTMLのように、専用のライブラリがある形式。
  JSONは[fsharp-tasuke:json-record](../json-record/SKILL.md)に従います。

## 書き方

以下のようにopenして、文字列を読むパーサの型の別名を定義します。

```fsharp
open System
open XParsec
open XParsec.Parsers
open XParsec.CharParsers

/// 状態を持たない、文字列を読むパーサ。
type TextParser<'a> = Parser<'a, char, unit, ReadableString>
```

部品には名前とドキュメントコメントを付けて、
文字列の処理を共通に担うモジュールへ置きます。

```fsharp
/// 改行を跨がない空白1文字。
/// 行の中の空白を読み飛ばす時に、後続の行まで巻き込まないようにする。
let private isInlineSpace (c: char) : bool =
    Char.IsWhiteSpace c && c <> '\r' && c <> '\n'

/// 行内の空白を0個以上読み飛ばす。
let inlineSpaces: TextParser<unit> = skipManySatisfies isInlineSpace

/// 行の残りを改行の手前まで読む。空でもよい。
let restOfLine: TextParser<string> = manyChars (satisfy (fun c -> c <> '\r' && c <> '\n'))
```

入力の全体を読むパーサは、最後に`eof`を置きます。
読み残しを黙って捨てずに、想定外の入力として失敗させるためです。

失敗は握り潰さずに呼び出し側へ伝えます。
人に見せるときは、
`ErrorFormatting.formatStringError`で失敗した位置と期待したものを含む説明に整形できます。

```fsharp
/// 入力の全体をパーサで読む。
let parseAll (p: TextParser<'a>) (text: string) : Result<'a, string> =
    match (p .>> eof) (Reader.ofString text ()) with
    | Ok value -> Ok value
    | Error error -> Error(ErrorFormatting.formatStringError text error)
```

## 繰り返しは読んだ分を後続へ返さない

XParsecの`<|>`と`choice`は、
選択肢が途中まで読んでから失敗しても、
読み始めの位置へ戻って次の選択肢を試します。

一方で`many`や`manyChars`のような繰り返しは、
取れるだけ取ってから先へ進み、
読んだ分を後続のパーサへ返しません。
正規表現の`(.*),`では`.*`が読み過ぎた分を後戻りして`,`へ譲りますが、
`manyChars anyChar .>> pchar ','`は`,`も含めて入力の最後まで読んでしまい、
後続の`pchar ','`が失敗します。

繰り返す文字の集合と直後の区切りが重ならないように組み立ててください。
上の例なら、区切りの文字を繰り返しの集合から外して、
`manyChars (satisfy (fun c -> c <> ','))`と書きます。
