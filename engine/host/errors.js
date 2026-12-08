'use strict';
// 结构化错误：任何失败都带 code / message / hint，绝不抛裸异常给客户端。
const CODES = {
  NOT_CONNECTED: 'No browser connected on this channel',
  NO_TARGET: 'No matching tab/target',
  STALE_INDEX: 'element_index is from an older snapshot',
  NOT_ACTIONABLE: 'Element cannot take that action',
  TIMEOUT: 'Operation exceeded its deadline',
  UNAUTHORIZED: 'Client failed the local handshake',
  CDP_ERROR: 'The browser refused the CDP command',
  AX_EMPTY: 'Accessibility tree was empty; falling back',
  OVERLOADED: 'Too many queued requests',
  INTERNAL: 'Unexpected engine failure',
};

const HINTS = {
  STALE_INDEX: 'Call tab.ax.write again and use the new indexes.',
  NOT_ACTIONABLE: 'Take a fresh snapshot; the element may be disabled or covered.',
  TIMEOUT: 'Raise timeoutMs or check whether the page is stuck loading.',
  UNAUTHORIZED: 'Run engine/install/install.sh, or check ~/.chrome-control/token.',
  CDP_ERROR: 'If DevTools is already attached to this tab, detach it first.',
  NOT_CONNECTED: 'Start the engine with --channel port|extension and check engine.status.',
};

class EngineError extends Error {
  constructor(code, message, extra = {}) {
    super(message || CODES[code] || code);
    this.code = CODES[code] ? code : 'INTERNAL';
    this.hint = extra.hint || HINTS[this.code] || undefined;
    this.detail = extra.detail || undefined;
  }

  toJSON() {
    const out = { code: this.code, message: this.message };
    if (this.hint) out.hint = this.hint;
    if (this.detail !== undefined) out.detail = this.detail;
    return out;
  }
}

function cdpError(method, error) {
  return new EngineError('CDP_ERROR', `CDP ${method} failed: ${error && error.message || 'unknown'}`,
    { detail: { method, cdpError: error } });
}

module.exports = { EngineError, CODES, HINTS, cdpError };
