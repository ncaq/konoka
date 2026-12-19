use crate::serialize::{HookInput, decode_hook_input};
use std::io::Read;

/// 任意の`Read`からデータを読み込みデコードして返す。
pub fn read_hook_input<R: Read>(mut reader: R) -> Result<HookInput, Box<dyn std::error::Error>> {
    let mut input = String::new();
    reader.read_to_string(&mut input)?;
    Ok(decode_hook_input(&input)?)
}
