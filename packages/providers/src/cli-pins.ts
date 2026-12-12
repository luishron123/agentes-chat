import { cliVersionAtLeast } from "./plans";

/**
 * The one way a computer gets its coding CLIs (ADR 0228 §6): pure data, served by the server to every runner
 * (`clis.pins`, `CLI_COPIES_PROTOCOL`) and built into the runner for an older server or none. For each CLI, one
 * version and each system's build at the vendor's own address, with the vendor's hash of it (or, where the vendor
 * publishes none, the one we took when pinning it). A runner runs the person's own copy at this version or newer;
 * otherwise it fetches this build on demand, checks the hash, keeps it in its own folder and runs that one, never
 * touching the person's. `scripts/cli-pins.ts` rewrites the list from the vendors' latest stable releases (the
 * `cli-pins` workflow, daily, as a pull request).
 */
/**
 * The seven coding CLIs, and Git for Windows' portable build (`git`), which Claude Code needs on Windows for its shell
 * (Git Bash) and the runner fetches like a CLI there.
 */
export type PinCli = "claude" | "codex" | "cursor" | "opencode" | "grok" | "antigravity" | "devin" | "git";

export const PIN_CLIS: readonly PinCli[] = [
  "claude",
  "codex",
  "cursor",
  "opencode",
  "grok",
  "antigravity",
  "devin",
  "git",
];

/** A system the runner fetches for: `<os>-<cpu>`, `-musl` on a Linux with musl's libc. */
export type PinPlatform =
  | "darwin-arm64"
  | "darwin-x64"
  | "linux-x64"
  | "linux-arm64"
  | "linux-x64-musl"
  | "linux-arm64-musl"
  | "win32-x64"
  | "win32-arm64";

export const PIN_PLATFORMS: readonly PinPlatform[] = [
  "darwin-arm64",
  "darwin-x64",
  "linux-x64",
  "linux-arm64",
  "linux-x64-musl",
  "linux-arm64-musl",
  "win32-x64",
  "win32-arm64",
];

export interface CliBuild {
  /** The vendor's own https address of this build. */
  url: string;
  hash: { algorithm: "sha256" | "sha512"; value: string };
  /** `file`: the download is the program itself; else an archive unpacked into the copy's folder. */
  archive: "file" | "tar.gz" | "zip";
  /** Leading folders dropped while unpacking (a package whose files sit under one top folder). */
  strip?: number;
  /** The program, relative to the copy's folder (the file's own name for `file`). */
  executable: string;
  /**
   * Files the program is started with, before its own arguments, relative to the copy's folder: Cursor's Windows
   * package is `node.exe` and its `index.js` (its `.cmd` launcher goes through cmd.exe and PowerShell, whose command
   * line is too short for a prompt and requotes it).
   */
  launch?: string[];
  /**
   * The program is made from this file of the package after unpacking (a copy): MinGit ships GNU bash as
   * `usr/bin/sh.exe` only, and bash started as `sh` runs in POSIX mode.
   */
  from?: string;
}

export interface CliPin {
  /** Operator lock. Prefer the verified build even over a newer user installation. */
  exact?: boolean;
  version: string;
  builds: Partial<Record<PinPlatform, CliBuild>>;
}

export type CliPins = Record<PinCli, CliPin>;

/**
 * What keeps each CLI from updating itself while the runner runs it, set on every process the runner starts: a copy
 * that replaced itself mid-turn would no longer be the one checked, and the person's own updates through its own
 * updater, outside agentes.chat.
 */
export const CLI_NO_SELF_UPDATE: Readonly<Record<string, string>> = {
  DISABLE_AUTOUPDATER: "1",
  OPENCODE_DISABLE_AUTOUPDATE: "true",
  GROK_DISABLE_AUTOUPDATER: "1",
  AGY_CLI_DISABLE_AUTO_UPDATE: "true",
};

const sha256 = (value: string) => ({ algorithm: "sha256" as const, value });
const sha512 = (value: string) => ({ algorithm: "sha512" as const, value });

/**
 * Sources: Claude Code's `manifest.json` per version (sha256, what its installer checks); Codex's release
 * `codex-package_SHA256SUMS` (its Linux packages are musl builds, run on any libc); OpenCode's release assets' sha256;
 * Cursor's and Grok's builds, which come with no published hash, hashed when pinned; the Antigravity CLI's manifests
 * per platform, the ones its installers read (sha512); the Devin CLI's `manifest.json`, the one its installer reads
 * (sha256); MinGit's release assets' sha256. Six of the seven have a build for Windows (ADR 0228 §6); the Devin CLI's
 * Windows builds are left out, since there it doesn't read an account's folder as its home (ADR 0253), and a computer
 * brain with no build for a system doesn't run there (`brainRunsOn`). No build: the runner can't fetch that CLI there
 * and the apps say so (`cli_outdated`, `not_installed`).
 */
export const CLI_PINS: CliPins = {
  claude: {
    version: "2.1.346",
    builds: {
      "darwin-arm64": {
        url: "https://downloads.claude.ai/claude-code-releases/2.1.346/darwin-arm64/claude",
        hash: sha256("65f4f3b6c732e4207d2aec33a56242f7d56174de531c76ac7ac5af402dc62136"),
        archive: "file",
        executable: "claude",
      },
      "darwin-x64": {
        url: "https://downloads.claude.ai/claude-code-releases/2.1.346/darwin-x64/claude",
        hash: sha256("f82a20200d901a49b42fcfba618eabcce33c6f51858f96220ab3c6634bc63fba"),
        archive: "file",
        executable: "claude",
      },
      "linux-x64": {
        url: "https://downloads.claude.ai/claude-code-releases/2.1.346/linux-x64/claude",
        hash: sha256("b76dfbed1b73751a5485bb8d44ea15325854909ac82010a77143b6210c220d06"),
        archive: "file",
        executable: "claude",
      },
      "linux-arm64": {
        url: "https://downloads.claude.ai/claude-code-releases/2.1.346/linux-arm64/claude",
        hash: sha256("da5e5a2b886c5d1322ceaeb7f187007f7fb43bed5420e570d8de7f136d2f9efb"),
        archive: "file",
        executable: "claude",
      },
      "linux-x64-musl": {
        url: "https://downloads.claude.ai/claude-code-releases/2.1.346/linux-x64-musl/claude",
        hash: sha256("8c07fd11c7a81970e15fd44fc94ebd1cb5afe83ffd013ef35fceab64185a15d2"),
        archive: "file",
        executable: "claude",
      },
      "linux-arm64-musl": {
        url: "https://downloads.claude.ai/claude-code-releases/2.1.346/linux-arm64-musl/claude",
        hash: sha256("316c7820a6f841eb7cffb2613ac39fe37d921d8e440a47d4b8f9c003c67ccbb5"),
        archive: "file",
        executable: "claude",
      },
      "win32-x64": {
        url: "https://downloads.claude.ai/claude-code-releases/2.1.346/win32-x64/claude.exe",
        hash: sha256("04bb534359956e47bd24441143fa86687b55054b6fc4ed7951ae7428589a655a"),
        archive: "file",
        executable: "claude.exe",
      },
      "win32-arm64": {
        url: "https://downloads.claude.ai/claude-code-releases/2.1.346/win32-arm64/claude.exe",
        hash: sha256("7bd754eda3b3f11d2a35920055bfdfeea2b5b9d8a7dd9d3cbbc0e3313b0fe7fe"),
        archive: "file",
        executable: "claude.exe",
      },
    },
  },
  codex: {
    version: "0.177.3",
    builds: {
      "darwin-arm64": {
        url: "https://github.com/openai/codex/releases/download/rust-v0.177.3/codex-package-aarch64-apple-darwin.tar.gz",
        hash: sha256("5cd7fc4752b7f9043fcbbf006ebe3bc733c7171ee5cdbf116fd43df1949b9736"),
        archive: "tar.gz",
        executable: "bin/codex",
      },
      "darwin-x64": {
        url: "https://github.com/openai/codex/releases/download/rust-v0.177.3/codex-package-x86_64-apple-darwin.tar.gz",
        hash: sha256("40db519595fe38ed193029cbb00d49234d612f4a661cb53e6678db6d4e93a389"),
        archive: "tar.gz",
        executable: "bin/codex",
      },
      "linux-x64": {
        url: "https://github.com/openai/codex/releases/download/rust-v0.177.3/codex-package-x86_64-unknown-linux-musl.tar.gz",
        hash: sha256("385ad23ba6e5c83fecd3dba8e01f03b1aa3f86d183e0828a0e7af8699f0db850"),
        archive: "tar.gz",
        executable: "bin/codex",
      },
      "linux-x64-musl": {
        url: "https://github.com/openai/codex/releases/download/rust-v0.177.3/codex-package-x86_64-unknown-linux-musl.tar.gz",
        hash: sha256("385ad23ba6e5c83fecd3dba8e01f03b1aa3f86d183e0828a0e7af8699f0db850"),
        archive: "tar.gz",
        executable: "bin/codex",
      },
      "linux-arm64": {
        url: "https://github.com/openai/codex/releases/download/rust-v0.177.3/codex-package-aarch64-unknown-linux-musl.tar.gz",
        hash: sha256("a2cc80cb84f729216d0c52304acb358cde6f0899b15306bbc81e995ecee55002"),
        archive: "tar.gz",
        executable: "bin/codex",
      },
      "linux-arm64-musl": {
        url: "https://github.com/openai/codex/releases/download/rust-v0.177.3/codex-package-aarch64-unknown-linux-musl.tar.gz",
        hash: sha256("a2cc80cb84f729216d0c52304acb358cde6f0899b15306bbc81e995ecee55002"),
        archive: "tar.gz",
        executable: "bin/codex",
      },
      "win32-x64": {
        url: "https://github.com/openai/codex/releases/download/rust-v0.177.3/codex-package-x86_64-pc-windows-msvc.tar.gz",
        hash: sha256("e3998128143b607e284d83064d700ed927c6993615d0124207054b93928a64db"),
        archive: "tar.gz",
        executable: "bin/codex.exe",
      },
      "win32-arm64": {
        url: "https://github.com/openai/codex/releases/download/rust-v0.177.3/codex-package-aarch64-pc-windows-msvc.tar.gz",
        hash: sha256("1c18df80213e31280a230e0e99025e48bc4036d7c26d1a25043cb8626855ba9c"),
        archive: "tar.gz",
        executable: "bin/codex.exe",
      },
    },
  },
  cursor: {
    version: "2026.11.22-e9042b2",
    builds: {
      "darwin-arm64": {
        url: "https://downloads.cursor.com/lab/2026.11.22-e9042b2/darwin/arm64/agent-cli-package.tar.gz",
        hash: sha256("92f39e448218897538bd801cdb01d69106ab37a86aaf3dc0e6b55159c79b75e2"),
        archive: "tar.gz",
        strip: 1,
        executable: "cursor-agent",
      },
      "darwin-x64": {
        url: "https://downloads.cursor.com/lab/2026.11.22-e9042b2/darwin/x64/agent-cli-package.tar.gz",
        hash: sha256("16cc7314128243b24d74575cae5f7e1a215656d48115d55084e2d6725ef7c542"),
        archive: "tar.gz",
        strip: 1,
        executable: "cursor-agent",
      },
      "linux-x64": {
        url: "https://downloads.cursor.com/lab/2026.11.22-e9042b2/linux/x64/agent-cli-package.tar.gz",
        hash: sha256("7663b1c5d1b56e095ef8e23bef38d66df6cfd665c4873470214e0e411f0f97b3"),
        archive: "tar.gz",
        strip: 1,
        executable: "cursor-agent",
      },
      "linux-arm64": {
        url: "https://downloads.cursor.com/lab/2026.11.22-e9042b2/linux/arm64/agent-cli-package.tar.gz",
        hash: sha256("7b7dd0020fb9a2a9e1e7e3f39e2f9f512d1dd9577174ecda8aa82ac31dbc9565"),
        archive: "tar.gz",
        strip: 1,
        executable: "cursor-agent",
      },
      // Its Windows installer's package (cursor.com/install?win32=true): Node and the CLI under one folder.
      "win32-x64": {
        url: "https://downloads.cursor.com/lab/2026.11.22-e9042b2/windows/x64/agent-cli-package.zip",
        hash: sha256("4bf0afdadaa41c2cb58508cb50984656a35b9d494fc92944ed1132a8a067086f"),
        archive: "zip",
        strip: 1,
        executable: "node.exe",
        launch: ["index.js"],
      },
      "win32-arm64": {
        url: "https://downloads.cursor.com/lab/2026.11.22-e9042b2/windows/arm64/agent-cli-package.zip",
        hash: sha256("e920523e611c8568a9b137e0e156861d5f6a5781a58a782f0025c311b3093d7f"),
        archive: "zip",
        strip: 1,
        executable: "node.exe",
        launch: ["index.js"],
      },
    },
  },
  opencode: {
    version: "2.5.1",
    builds: {
      "darwin-arm64": {
        url: "https://github.com/anomalyco/opencode/releases/download/v2.5.1/opencode-darwin-arm64.zip",
        hash: sha256("f24bb17c7176a9064827b5098d953583aed4df89b01432ae99abfe3e6068e5ca"),
        archive: "zip",
        executable: "opencode",
      },
      "darwin-x64": {
        url: "https://github.com/anomalyco/opencode/releases/download/v2.5.1/opencode-darwin-x64.zip",
        hash: sha256("efc0f085c91830c1de26c9022b1e0f4e620695a66f0ff4dc6070afa0236d14a2"),
        archive: "zip",
        executable: "opencode",
      },
      "linux-x64": {
        url: "https://github.com/anomalyco/opencode/releases/download/v2.5.1/opencode-linux-x64.tar.gz",
        hash: sha256("44fb9fb3de611c98ea42a1f5b5fc016952044f69afafd392b86f867b64291def"),
        archive: "tar.gz",
        executable: "opencode",
      },
      "linux-arm64": {
        url: "https://github.com/anomalyco/opencode/releases/download/v2.5.1/opencode-linux-arm64.tar.gz",
        hash: sha256("6afc1b953127381518082622e338aec53d4f11f4840d99c3123e3b8845f23372"),
        archive: "tar.gz",
        executable: "opencode",
      },
      "linux-x64-musl": {
        url: "https://github.com/anomalyco/opencode/releases/download/v2.5.1/opencode-linux-x64-musl.tar.gz",
        hash: sha256("f63eb18f629813fa5a79585c054964bbb85d28423a70ca2602d1949b43c16ed2"),
        archive: "tar.gz",
        executable: "opencode",
      },
      "linux-arm64-musl": {
        url: "https://github.com/anomalyco/opencode/releases/download/v2.5.1/opencode-linux-arm64-musl.tar.gz",
        hash: sha256("befa94dd732dbb13cfc10c01bb5c84cba25885ee82b4fa8edf656d6958ff96d7"),
        archive: "tar.gz",
        executable: "opencode",
      },
      "win32-x64": {
        url: "https://github.com/anomalyco/opencode/releases/download/v2.5.1/opencode-windows-x64.zip",
        hash: sha256("0072544b2a8bc9c8abbd866c7989bf41e70e8ff003b077acec8edbe63e7fe430"),
        archive: "zip",
        executable: "opencode.exe",
      },
      "win32-arm64": {
        url: "https://github.com/anomalyco/opencode/releases/download/v2.5.1/opencode-windows-arm64.zip",
        hash: sha256("a541edc0d6fd12d8ce5c3c768edbbeb92810dc0bb7b56e44b7909a2f3b8f759c"),
        archive: "zip",
        executable: "opencode.exe",
      },
    },
  },
  grok: {
    version: "1.0.106",
    builds: {
      "darwin-arm64": {
        url: "https://x.ai/cli/grok-1.0.106-macos-aarch64",
        hash: sha256("3ee7ba24e3c1b8252882d5ccd4e30c3b0d0c245527266f81447a1ba20e80ae42"),
        archive: "file",
        executable: "grok",
      },
      "darwin-x64": {
        url: "https://x.ai/cli/grok-1.0.106-macos-x86_64",
        hash: sha256("2dfc822e957803ccd70e5836fb74fef2b79f3aba4f232f333a6bfae631581644"),
        archive: "file",
        executable: "grok",
      },
      "linux-x64": {
        url: "https://x.ai/cli/grok-1.0.106-linux-x86_64",
        hash: sha256("73e6e0dcb737e85ead1f463073fae12662262493e4bbc4df5368042ae0bfa1cd"),
        archive: "file",
        executable: "grok",
      },
      "linux-arm64": {
        url: "https://x.ai/cli/grok-1.0.106-linux-aarch64",
        hash: sha256("235612a56544557bef8cac1b4384a1c17e817df857e640f3f945a2d848fdec13"),
        archive: "file",
        executable: "grok",
      },
      "win32-x64": {
        url: "https://x.ai/cli/grok-1.0.106-windows-x86_64.exe",
        hash: sha256("80d2bde377c06d205cabf823505a0f603321c3f1b5c19d728bba7d3ea39fd206"),
        archive: "file",
        executable: "grok.exe",
      },
      "win32-arm64": {
        url: "https://x.ai/cli/grok-1.0.106-windows-aarch64.exe",
        hash: sha256("5a392dcdf30d6f3558add9a90a112f19744a8758d6785a2f161fc531b7205ed9"),
        archive: "file",
        executable: "grok.exe",
      },
    },
  },
  antigravity: {
    version: "1.5.30",
    builds: {
      "darwin-arm64": {
        url: "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.30-6546581994995712/darwin-arm/cli_mac_arm64.tar.gz",
        hash: sha512(
          "e6fcb2c45c73fb3865dd7e15c41a42d93c2d20133dd99899f74e369f9e2580a40cd42b231c047948e2d41aef7400808a6a64b65002a321a5ae330f6c64c039c6",
        ),
        archive: "tar.gz",
        executable: "antigravity",
      },
      "darwin-x64": {
        url: "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.30-6546581994995712/darwin-x64/cli_mac_x64.tar.gz",
        hash: sha512(
          "8ac994f0f24e0817e5641ebfd51517d392f629570f8462cbdbc08a26df79609bdc939806670ce1e10fa0dd44d1e26f528b85f4fffd3b5812088cca99cbfadfec",
        ),
        archive: "tar.gz",
        executable: "antigravity",
      },
      "linux-x64": {
        url: "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.30-6546581994995712/linux-x64/cli_linux_x64.tar.gz",
        hash: sha512(
          "de52a594377781005cf96e28736e15f9e198abec6c473a366ada3c96072798d37a6327c8af4e6297e9bada5f3a1419c686588d85d09ac59a38335525d99dc868",
        ),
        archive: "tar.gz",
        executable: "antigravity",
      },
      "linux-arm64": {
        url: "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.30-6546581994995712/linux-arm/cli_linux_arm64.tar.gz",
        hash: sha512(
          "9d8cd240217558b6bfd78d1128f61972266e2da8461f1c0a099e211042847863c50bc9873232f3927b123901585faa8513375b614cd4318817452b41562f0e83",
        ),
        archive: "tar.gz",
        executable: "antigravity",
      },
      "linux-x64-musl": {
        url: "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.30-6546581994995712/linux-x64-musl/cli_linux_x64_musl.tar.gz",
        hash: sha512(
          "a0e4dca2cfb9b745bc8ece3724529438ab9ec970b316c97d4765e0bee8d018425d466892d5e31e415615849143858a9cd0935ebfdfb4a295ccc9e8bd1562ba6c",
        ),
        archive: "tar.gz",
        executable: "antigravity",
      },
      "linux-arm64-musl": {
        url: "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.30-6546581994995712/linux-arm-musl/cli_linux_arm64_musl.tar.gz",
        hash: sha512(
          "5bd84a425bcf2a6c7491c741ba26cf2446f121912ee5bbb484cb45413a72d66da0461defe6f26798460ea9e02aae43fec8ed34e507a719eb594d5d95d3398c7b",
        ),
        archive: "tar.gz",
        executable: "antigravity",
      },
      "win32-x64": {
        url: "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.30-6546581994995712/windows-x64/cli_windows_x64.exe",
        hash: sha512(
          "734b2590ffa9b23b9f8a0e8328d9a74ed0daa9f46e6552c3abdc945827365235e4323d7d4d782c8e748d4653cba4763bef5b29c881c62e7022b2cf5ccee4d31d",
        ),
        archive: "file",
        executable: "agy.exe",
      },
      "win32-arm64": {
        url: "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.30-6546581994995712/windows-arm/cli_windows_arm64.exe",
        hash: sha512(
          "835ab6307b474dbf91a449461304f5200349c8100bf2079fffd1e63f3ee5502b74c10392d869a45395219375768714a77eade61317ab01fd4b51989c93524b99",
        ),
        archive: "file",
        executable: "agy.exe",
      },
    },
  },
  devin: {
    version: "3000.15.14",
    builds: {
      "darwin-arm64": {
        url: "https://static.devin.ai/cli/3000.15.14/devin-3000.15.14-aarch64-apple-darwin.tar.gz",
        hash: sha256("23911fdf9b5c45ebefa382e57ff1996e762c2b30a2fe1f4b536fa633e2fcbd1f"),
        archive: "tar.gz",
        executable: "bin/devin",
      },
      "darwin-x64": {
        url: "https://static.devin.ai/cli/3000.15.14/devin-3000.15.14-x86_64-apple-darwin.tar.gz",
        hash: sha256("5f9197bac49d90c1c213a9405326588503d7813942f347cdcc4a21bdab6b5189"),
        archive: "tar.gz",
        executable: "bin/devin",
      },
      "linux-x64": {
        url: "https://static.devin.ai/cli/3000.15.14/devin-3000.15.14-x86_64-unknown-linux.tar.gz",
        hash: sha256("d219f885ed601d1424ae2ecdf5b37441cf60f15a38a4961d2a6f0b41ec913f28"),
        archive: "tar.gz",
        executable: "bin/devin",
      },
      "linux-arm64": {
        url: "https://static.devin.ai/cli/3000.15.14/devin-3000.15.14-aarch64-unknown-linux.tar.gz",
        hash: sha256("66a84d89ffff16bb0c4acdd8597102d752b3f4bf4ab53ff249637ac6ec698f87"),
        archive: "tar.gz",
        executable: "bin/devin",
      },
      "linux-x64-musl": {
        url: "https://static.devin.ai/cli/3000.15.14/devin-3000.15.14-x86_64-unknown-linux.tar.gz",
        hash: sha256("d219f885ed601d1424ae2ecdf5b37441cf60f15a38a4961d2a6f0b41ec913f28"),
        archive: "tar.gz",
        executable: "bin/devin",
      },
      "linux-arm64-musl": {
        url: "https://static.devin.ai/cli/3000.15.14/devin-3000.15.14-aarch64-unknown-linux.tar.gz",
        hash: sha256("66a84d89ffff16bb0c4acdd8597102d752b3f4bf4ab53ff249637ac6ec698f87"),
        archive: "tar.gz",
        executable: "bin/devin",
      },
    },
  },
  // Git for Windows' portable build (github.com/git-for-windows/git releases, their sha256), on Windows only: Claude
  // Code's shell there is Git Bash.
  git: {
    version: "2.56.1",
    builds: {
      "win32-x64": {
        url: "https://github.com/git-for-windows/git/releases/download/v2.56.1.windows.1/MinGit-2.56.1-64-bit.zip",
        hash: sha256("4a92850b6e917da4fd010669b614b55dccf5b0ec333a534cc4be4700dfefdafd"),
        archive: "zip",
        executable: "usr/bin/bash.exe",
        from: "usr/bin/sh.exe",
      },
      "win32-arm64": {
        url: "https://github.com/git-for-windows/git/releases/download/v2.56.1.windows.1/MinGit-2.56.1-arm64.zip",
        hash: sha256("96571e442e90523a90e5fd8661b4c4e43bc192910f3c6db938816e6955b4cc8c"),
        archive: "zip",
        executable: "usr/bin/bash.exe",
        from: "usr/bin/sh.exe",
      },
    },
  },
};

/** This system's name in the pins (`darwin-arm64`, `linux-x64-musl`…); null: a system no CLI is pinned for. */
export function pinPlatformOf(platform: string, arch: string, musl: boolean): PinPlatform | null {
  const cpu = arch === "x64" || arch === "amd64" ? "x64" : arch === "arm64" || arch === "aarch64" ? "arm64" : null;
  if (!cpu) return null;
  if (platform === "darwin") return `darwin-${cpu}`;
  if (platform === "linux") return musl ? `linux-${cpu}-musl` : `linux-${cpu}`;
  if (platform === "win32") return `win32-${cpu}`;
  return null;
}

/** The person's own copy runs when it is at the pinned version or newer (a line with no version never does). */
export const ownCopyServes = (pin: CliPin, versionLine: string | null | undefined) =>
  !pin.exact && cliVersionAtLeast(versionLine, pin.version) === true;

const HEX = { sha256: /^[0-9a-f]{64}$/, sha512: /^[0-9a-f]{128}$/ } as const;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const SAFE_PATH = /^(?!\/)(?!.*\.\.)[\w.@/-]{1,120}$/;

/**
 * A pin list as the runner takes it from the wire: https addresses only, a well-formed hash, a relative program path
 * with no `..`. A CLI or build that doesn't pass is left out; null when nothing does.
 */
export function parseCliPins(v: unknown): Partial<CliPins> | null {
  if (!isObj(v)) return null;
  const out: Partial<CliPins> = {};
  for (const cli of PIN_CLIS) {
    const pin = v[cli];
    if (!isObj(pin) || typeof pin.version !== "string" || !/^[\w.+-]{1,60}$/.test(pin.version)) continue;
    if (cli !== "cursor" && !/^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/.test(pin.version)) continue;
    if (!isObj(pin.builds)) continue;
    const builds: CliPin["builds"] = {};
    for (const platform of PIN_PLATFORMS) {
      const b = pin.builds[platform];
      if (!isObj(b) || typeof b.url !== "string" || !b.url.startsWith("https://") || b.url.length > 500) continue;
      const hash = b.hash;
      if (!isObj(hash) || (hash.algorithm !== "sha256" && hash.algorithm !== "sha512")) continue;
      if (typeof hash.value !== "string" || !HEX[hash.algorithm].test(hash.value)) continue;
      if (b.archive !== "file" && b.archive !== "tar.gz" && b.archive !== "zip") continue;
      if (typeof b.executable !== "string" || !SAFE_PATH.test(b.executable)) continue;
      const strip = typeof b.strip === "number" && Number.isInteger(b.strip) && b.strip >= 0 && b.strip <= 3;
      const launch = b.launch;
      if (
        launch !== undefined &&
        !(
          Array.isArray(launch) &&
          launch.length <= 4 &&
          launch.every((f) => typeof f === "string" && SAFE_PATH.test(f))
        )
      ) {
        continue;
      }
      if (b.from !== undefined && (typeof b.from !== "string" || !SAFE_PATH.test(b.from))) continue;
      builds[platform] = {
        url: b.url,
        hash: { algorithm: hash.algorithm, value: hash.value },
        archive: b.archive,
        executable: b.executable,
        ...(strip ? { strip: b.strip as number } : {}),
        ...(Array.isArray(launch) && launch.length ? { launch: launch as string[] } : {}),
        ...(typeof b.from === "string" ? { from: b.from } : {}),
      };
    }
    if (Object.keys(builds).length)
      out[cli] = { version: pin.version, builds, ...(pin.exact === true ? { exact: true } : {}) };
  }
  return Object.keys(out).length ? out : null;
}
