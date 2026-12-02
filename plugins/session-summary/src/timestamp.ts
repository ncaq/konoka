/**
 * ISO 8601風の時刻を、ファイル名やディレクトリ名に使える文字列にします。
 * 時刻は実行環境のタイムゾーンで表します。
 * ファイル名に使えない環境のある`:`の代わりに`-`で区切ります。
 */
export function timestamp(date: Date = new Date()): string {
  const pad = (n: number): string => String(n).padStart(2, "0");
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const time = `${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
  return `${day}T${time}`;
}
