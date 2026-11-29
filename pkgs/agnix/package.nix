{
  lib,
  rustPlatform,
  fetchCrate,
}:
let
  version = "0.62.0";
in
rustPlatform.buildRustPackage {
  pname = "agnix";
  inherit version;

  src = fetchCrate {
    pname = "agnix-cli";
    inherit version;
    hash = "sha256-c8XyxO5R8z3gusbqwu0G4ZcwVChIIObtCCLhOCe87tg=";
  };

  cargoHash = "sha256-NXXIo5YKJdFYN6pv81AjHF0K0qfxQ3nJXtpIgvryqzU=";

  # crates.ioのソースには統合テスト用のフィクスチャが含まれないためスキップ。
  doCheck = false;

  meta = {
    description = "The missing linter and LSP for AI coding assistants";
    homepage = "https://github.com/agent-sh/agnix";
    license = with lib.licenses; [
      mit
      asl20
    ];
    mainProgram = "agnix";
  };
}
