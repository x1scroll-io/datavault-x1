#!/usr/bin/env bash
# Agent 001 Memory Protocol — One-Line Installer
# Usage: curl -sSf https://raw.githubusercontent.com/x1scroll-io/datavault-x1/main/agent001-cli/install.sh | bash
#
# What this installs:
#   - Agent 001 CLI (agent001 command)
#   - PermaData Rust encoder/decoder
#   - Node.js dependencies
#
# Requirements: Node.js 18+, Rust toolchain (for encoder), bash

set -euo pipefail

AGENT001_DIR="${AGENT001_DIR:-$HOME/.agent001}"
BIN_DIR="${AGENT001_DIR}/bin"
REPO="https://github.com/x1scroll-io/datavault-x1"
ENCODER_REPO="https://github.com/x1scroll-io/onchain-compress"

echo ""
echo "🧠 Agent 001 Memory Protocol — Installer"
echo "   Installing to: ${AGENT001_DIR}"
echo ""

# 1. Create dirs
mkdir -p "${AGENT001_DIR}" "${BIN_DIR}" "${AGENT001_DIR}/chunks"

# 2. Check Node.js
if ! command -v node &>/dev/null; then
  echo "❌ Node.js not found. Install Node.js 18+ from https://nodejs.org"
  exit 1
fi
NODE_VER=$(node -e "console.log(process.version.slice(1).split('.')[0])")
if [ "$NODE_VER" -lt 18 ]; then
  echo "❌ Node.js 18+ required (found v${NODE_VER})"
  exit 1
fi
echo "✅ Node.js $(node --version)"

# 3. Check/install Rust (for encoder)
if command -v cargo &>/dev/null; then
  echo "✅ Rust $(cargo --version)"
else
  echo "📦 Installing Rust..."
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --quiet
  source "$HOME/.cargo/env"
fi

# 4. Clone + build encoder
ENCODER_DIR="${AGENT001_DIR}/onchain-compress"
if [ ! -f "${BIN_DIR}/encode" ] || [ ! -f "${BIN_DIR}/decode" ]; then
  echo "📦 Building PermaData encoder/decoder..."
  if [ ! -d "${ENCODER_DIR}" ]; then
    git clone --quiet "${ENCODER_REPO}" "${ENCODER_DIR}"
  else
    cd "${ENCODER_DIR}" && git pull --quiet
  fi
  cd "${ENCODER_DIR}/encoder-rs"
  cargo build --release --quiet
  cp target/release/encode "${BIN_DIR}/encode"
  cp target/release/decode "${BIN_DIR}/decode"
  echo "✅ Encoder/decoder built"
else
  echo "✅ Encoder/decoder already installed"
fi

# 5. Clone datavault-x1 scripts
CLI_DIR="${AGENT001_DIR}/cli"
if [ ! -d "${CLI_DIR}" ]; then
  git clone --quiet --depth=1 "${REPO}" "${CLI_DIR}"
else
  cd "${CLI_DIR}" && git pull --quiet
fi

# 6. Install Node deps
cd "${CLI_DIR}"
if [ ! -d "node_modules" ]; then
  echo "📦 Installing Node.js dependencies..."
  npm install --quiet
fi

# 7. Write agent001 CLI wrapper
cat > "${BIN_DIR}/agent001" << 'WRAPPER'
#!/usr/bin/env bash
# Agent 001 CLI
CLI_DIR="$(dirname "$0")/../cli"
NODE_SCRIPT="${CLI_DIR}/agent001-cli/agent001.mjs"
AGENT001_ENCODER_PATH="$(dirname "$0")/encode"
AGENT001_DECODER_PATH="$(dirname "$0")/decode"
export AGENT001_ENCODER_PATH AGENT001_DECODER_PATH
exec node --experimental-vm-modules "${NODE_SCRIPT}" "$@"
WRAPPER
chmod +x "${BIN_DIR}/agent001"

# 8. Add to PATH if not already there
PROFILE_FILE="${HOME}/.bashrc"
[ -f "${HOME}/.zshrc" ] && PROFILE_FILE="${HOME}/.zshrc"
if ! grep -q "agent001" "${PROFILE_FILE}" 2>/dev/null; then
  echo "" >> "${PROFILE_FILE}"
  echo "# Agent 001 Memory Protocol" >> "${PROFILE_FILE}"
  echo "export PATH=\"\$HOME/.agent001/bin:\$PATH\"" >> "${PROFILE_FILE}"
fi
export PATH="${BIN_DIR}:${PATH}"

echo ""
echo "✅ Agent 001 installed successfully!"
echo ""
echo "   Quick start:"
echo "   1. Set your keypair:  export AGENT001_KEYPAIR_PATH=/path/to/wallet.json"
echo "   2. Set your index:    export AGENT001_INDEX_PATH=/path/to/AGENT_001_INDEX.md"
echo "   3. Recall from chain: agent001 recall"
echo "   4. Commit to chain:   agent001 commit"
echo "   5. Check status:      agent001 status"
echo ""
echo "   Restart your terminal or run: source ${PROFILE_FILE}"
echo ""
