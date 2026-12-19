# 走査と行の部品の実装

[SKILL.md](./SKILL.md)の`TextParser`と`restOfLine`に続けて、
文字列の処理を共通に担うモジュールへ置く部品の実装です。

## 走査

```fsharp
/// 一致した箇所1つ。開始位置と長さと、パーサが返した値。
type Found<'a> = { Index: int; Length: int; Value: 'a }

/// 文字列を先頭から走査して、パーサが読めた箇所を重ならないように順に列挙する。
/// 読めなかった位置は1文字進めてやり直す。
/// 何も読み進めない成功は、同じ位置で止まり続けないように一致として扱わない。
/// 列挙は求められた分だけ進むので、最初の一致だけが要る時は文書の残りを走査しない。
let private findSeq (p: TextParser<'a>) (text: string) : Found<'a> seq =
    seq {
        let reader = Reader.ofString text ()

        while not reader.AtEnd do
            let start = reader.Index

            match p reader with
            | Ok value when start < reader.Index ->
                yield
                    { Index = start
                      Length = reader.Index - start
                      Value = value }
            | _ ->
                reader.Index <- start
                reader.Skip()
    }

/// パーサが読めた箇所を全て、重ならないように列挙する。
let findAll (p: TextParser<'a>) (text: string) : Found<'a> list = List.ofSeq (findSeq p text)

/// パーサが読めた最初の箇所。見つけた時点で走査を止める。
let tryFind (p: TextParser<'a>) (text: string) : Found<'a> option = Seq.tryHead (findSeq p text)

/// パーサが読めた箇所を、パーサが返した文字列へ置き換える。
/// 走査するのは元の文字列だけなので、置き換えた後の文字列がもう一度読まれることは無い。
let replace (p: TextParser<string>) (text: string) : string =
    // 一致ごとに、手前の読まれなかった部分と置き換えた文字列を繋ぎ、次の読み始めの位置を持ち回る。
    let replaced, last =
        findAll p text
        |> List.mapFold
            (fun position found ->
                text.Substring(position, found.Index - position) + found.Value,
                found.Index + found.Length)
            0

    String.concat "" (replaced @ [ text.Substring last ])

/// パーサが読めた箇所を取り除く。
let remove (p: TextParser<'a>) (text: string) : string = replace (p >>% "") text
```

以下をテストで固定します。

- 0文字でも成功するパーサを渡しても、`findAll`が止まって何も返さないこと。
- `findAll`が、読めた箇所の位置と長さと値を、重ならないように返すこと。
- `replace`が、置き換えた後の文字列を読み直さないこと。
  `replace (pchar 'a' >>% "aa") "aba"`は`"aabaa"`になります。

## 行

行の部品は`\n`を改行として見ます。
`\r\n`の入力は、入口で`\n`へ揃えてから渡します。

```fsharp
/// 行頭であることを確かめる。入力は読み進めない。
/// 文書の先頭か、直前が改行の位置を行頭とする。
let lineStart: TextParser<unit> =
    fun reader ->
        if reader.Index = 0 || reader.Input.TryItem(reader.Index - 1) = ValueSome '\n' then
            preturn () reader
        else
            fail (Message "行頭ではありません") reader

/// 行末であることを確かめる。入力は読み進めない。
/// 文書の末尾か、直後が改行の位置を行末とする。
let lineEnd: TextParser<unit> =
    fun reader ->
        match reader.Peek() with
        | ValueNone
        | ValueSome '\n' -> preturn () reader
        | ValueSome _ -> fail (Message "行末ではありません") reader

/// 1行を読み、行末の改行も読み進める。空行も1行として読む。
/// `\n`の手前までを1行とするので、行の中に残った`\r`は行の中身として読む。
/// restOfLineは`\r`でも止まるので、ここでは使わない。
/// `\r`の位置で何も読み進めずに成功して、繰り返すと同じ位置で止まり続けるためである。
/// 文書の末尾では失敗するので、繰り返しても同じ位置で止まり続けない。
let anyLine: TextParser<string> =
    notFollowedBy eof
    >>. manyChars (satisfy (fun c -> c <> '\n'))
    .>> optional (pchar '\n')

/// 次の1行をchooseが受け付けた時だけ読み進めて、chooseの結果を返す。
/// 受け付けなければ読み進めずに失敗する。
let lineChoose (choose: string -> 'a option) : TextParser<'a> =
    fun reader ->
        let start = reader.Index

        match anyLine reader with
        | Ok line ->
            match choose line with
            | Some value -> preturn value reader
            | None ->
                reader.Index <- start
                pzero reader
        | Error error -> Error error
```

`lineChoose`は、区切りの行に挟まれた行の並びを読むような場面で使います。

```fsharp
/// 区切りだけの行。
let private delimiterLine: TextParser<unit> =
    lineChoose (fun line -> if line = "---" then Some() else None)

/// 区切りの行に挟まれた行の並び。閉じの区切りの行が無ければ読めない。
let private block: TextParser<string list> =
    delimiterLine
    >>. (many (lineChoose (fun line -> if line = "---" then None else Some line))
         |>> List.ofSeq)
    .>> delimiterLine
```

`lineChoose`が受け付けなかった行を読み進めないことは、
`<|>`と組み合わせた結果からは確かめられません。
`<|>`は右のパーサを試す前に、読み位置を自分で戻すためです。
テストでは`Reader`へ直接適用して、失敗した後の読み位置を見ます。
