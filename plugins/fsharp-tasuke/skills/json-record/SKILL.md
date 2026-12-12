---
name: json-record
description: Read and write JSON in F# as records with FSharp.SystemTextJson and one shared JsonSerializerOptions, instead of building or walking JsonNode trees. Use when writing or reviewing F# code that serializes or deserializes JSON, including HTTP API requests and responses.
user-invocable: false
---

# JSONはレコードとの対応で読み書きする

F#でJSONを読み書きするときは、
[FSharp.SystemTextJson](https://github.com/Tarmil/FSharp.SystemTextJson)を組み込んだ`System.Text.Json`で、
F#のレコードとの対応として読み書きしてください。
`JsonNode`や`JsonDocument`で木を組み立てたり、
キーの道を辿って値を読んだりはしません。

木を手で扱うと、どの欄を読み書きしているのかが型に現れず、
キーの綴りの誤りや欄の型の食い違いが実行するまで分かりません。
レコードにすれば欄の名前と型がレコードの定義に集まり、
読む側も書く側もコンパイラが検査します。
FSharp.SystemTextJsonを組み込むと、
`option`型や判別共用体やF#のリストもJSONと対応させられます。

## 外部のAPIの応答は読む欄だけのレコードで受ける

APIの応答を受けるレコードには、
応答の全ての欄ではなく、
プログラムが実際に読む欄だけを持たせます。
`System.Text.Json`は既定でレコードに無い欄を読み飛ばすので、
使わない欄まで定義する必要はありません。

APIへ送るボディもレコードで組み立てます。
`System.Net.Http.Json`の`ReadFromJsonAsync`や`PostAsJsonAsync`にも、
下の`JsonCodec.serializerOptions`を渡します。

## 設定は1箇所に置く

`JsonSerializerOptions`は1つのモジュールに1つだけ作って、
読み書きする全ての箇所から同じ設定を使います。
箇所ごとに設定を作ると、キーの命名やエスケープの扱いが箇所ごとにずれていきます。

```fsharp
module MyApp.JsonCodec

open System.Text.Encodings.Web
open System.Text.Json
open System.Text.Json.Serialization

/// 読み書きの全ての箇所で使う設定。
let serializerOptions: JsonSerializerOptions =
    let options =
        JsonSerializerOptions(
            WriteIndented = true,
            PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
            Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping
        )

    JsonFSharpOptions
        .Default()
        .WithSkippableOptionFields(SkippableOptionFields.Always, deserializeNullAsNone = true)
        .AddToJsonSerializerOptions options

    options

/// 値をJSON文字列へ直列化する。ファイルとして書き出すため末尾に改行を付ける。
let serialize<'T> (value: 'T) : string =
    JsonSerializer.Serialize(value, serializerOptions) + "\n"
```

- `JsonFSharpOptions`は`JsonFSharpOptions.Default().With...`のフルーエントビルダーで設定し、
  `AddToJsonSerializerOptions`で`JsonSerializerOptions`へ組み込みます。
- `PropertyNamingPolicy`は相手のJSONのキーの形に合わせて、
  `JsonNamingPolicy.CamelCase`や`JsonNamingPolicy.SnakeCaseLower`などを選びます。
  レコードの欄の名前はF#の慣習通りのPascalCaseのままにします。
- `JavaScriptEncoder.UnsafeRelaxedJsonEscaping`は日本語などをエスケープせずにそのまま書くので、
  書き出したファイルの内容や差分をそのまま読めます。
  HTMLで意味を持つ文字もエスケープしないので、
  HTMLの中へ埋め込むJSONには使いません。
- `JsonSerializer.Serialize`は末尾に改行を付けないので、
  ファイルとして書き出すときは改行を1つ付けます。
- 読むときと書くときで設定を分ける必要がある場合も、
  同じモジュールに置いて、共通の部分は1つの関数から作ります。

## option型の欄は省けるようにする

FSharp.SystemTextJsonの既定では、
`None`は`null`として書かれます。
読むときは、`option`型の欄でもJSONに欄が無いと失敗します。

外部のAPIの応答や、
以前に書き出したファイルを後から欄を足したレコードで読む場合のように、
読むJSONは欄が欠けていることがあります。
上の設定の`WithSkippableOptionFields`は、
読むときに欄が無いことも`null`も`None`として読めるようにします。
書くときは`None`の欄を`null`として書かずに、欄ごと省きます。

`deserializeNullAsNone`を付けずに欄を省けることだけを許すと、
`null`として書かれた欄を`Some`の中身として読もうとします。
`int option`の欄では失敗し、`string option`の欄では`Some null`になります。

## JSONの`null`を読んだ結果を検査する

FSharp.SystemTextJsonを組み込んでいれば、
JSONの`null`だけの入力をレコードやF#のリストとして読むと失敗します。
しかし配列や`string`として読むと、
`JsonSerializer.Deserialize`は失敗せずに`null`を返します。
F#のコードは値が`null`にならない前提で書くので、
そのまま渡すと離れた所で`NullReferenceException`になります。
型を問わない読み込みの関数では検査して、その場で失敗させます。

```fsharp
/// JSON文字列を値へ読む。
let deserialize<'T> (json: string) : 'T =
    let value = JsonSerializer.Deserialize<'T>(json, serializerOptions)

    match box value with
    | null -> raise (JsonException "JSONがnullです")
    | _ -> value
```
