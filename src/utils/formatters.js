const E8 = 100_000_000n;
const E16 = E8 * E8;
const UNLIMITED_QTY = 100000;

function isUnlimitedQty(maxQty) {
  return Number(maxQty) >= 1000;
}

function formatQtyUpper(maxQty) {
  return isUnlimitedQty(maxQty) ? 'Unlimited' : String(maxQty);
}

function formatQtyRange(minQty, maxQty) {
  return isUnlimitedQty(maxQty) ? `${minQty} – Unlimited` : `${minQty} – ${maxQty}`;
}

function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function parseUsdtToE8(input) {
  if (typeof input === 'bigint') return input;
  if (input === null || input === undefined) {
    throw new Error('Invalid amount: empty');
  }
  const str = String(input).trim();
  const match = str.match(/^([+-])?(\d+)(?:\.(\d+))?$/);
  if (!match) {
    throw new Error(`Invalid decimal amount: "${str}"`);
  }
  const sign = match[1] === '-' ? -1n : 1n;
  const whole = BigInt(match[2]);
  const fracRaw = (match[3] || '').slice(0, 8).padEnd(8, '0');
  const frac = BigInt(fracRaw);
  return sign * (whole * E8 + frac);
}

function formatE8ToUsdt(valueE8, minDecimals = 2) {
  const val = BigInt(valueE8);
  const negative = val < 0n;
  const abs = negative ? -val : val;
  const whole = abs / E8;
  let fracStr = (abs % E8).toString().padStart(8, '0');
  fracStr = fracStr.replace(/0+$/, '');
  if (fracStr.length < minDecimals) {
    fracStr = fracStr.padEnd(minDecimals, '0');
  }
  const prefix = negative ? '-' : '';
  return fracStr.length > 0 ? `${prefix}${whole}.${fracStr}` : `${prefix}${whole}`;
}

function calculateBdtFromUsdt(usdtInput, rateInput = '125') {
  const usdtE8 = parseUsdtToE8(usdtInput);
  let rateE8;
  try {
    rateE8 = parseUsdtToE8(rateInput || '125');
  } catch (_) {
    rateE8 = 125n * E8;
  }
  if (rateE8 <= 0n) {
    rateE8 = 125n * E8;
  }
  let wholeTaka = (usdtE8 * rateE8 + E16 / 2n) / E16;
  if (usdtE8 > 0n && wholeTaka < 1n) {
    wholeTaka = 1n;
  }
  const rateDisplay =
    rateE8 % E8 === 0n ? (rateE8 / E8).toString() : formatE8ToUsdt(rateE8, 2);
  const bdtRaw = wholeTaka.toString();
  const bdtDisplay = Number(wholeTaka).toLocaleString('en-US');

  return {
    bdtWhole: wholeTaka,
    bdtRaw,
    bdtDisplay,
    rateDisplay,
  };
}

function formatBdtDisplay(rawBdt) {
  if (rawBdt === null || rawBdt === undefined || rawBdt === '') return '0';
  const cleaned = String(rawBdt).replace(/,/g, '').trim();
  const num = Number(cleaned);
  return Number.isFinite(num) ? Math.round(num).toLocaleString('en-US') : cleaned;
}

function normalizeBdPhoneNumber(raw) {
  if (!raw) return null;
  let cleaned = String(raw)
    .trim()
    .replace(/^(?:number|sender|from|phone|mobile|bkash|nagad)\s*[:=#-]?\s*/i, '')
    .replace(/[\s\-()]/g, '');
  cleaned = cleaned.replace(/^\+?88(?=01\d{9}$)/, '');
  if (/^01[3-9]\d{8}$/.test(cleaned)) {
    return cleaned;
  }
  return null;
}

function normalizeMfsTrxId(raw) {
  if (!raw) return null;
  const cleaned = String(raw)
    .trim()
    .replace(/^(?:trxid|txid|trx|tx|trans|id)\s*[:=#-]?\s*/i, '')
    .trim()
    .toUpperCase();
  if (!/^[A-Z0-9]{5,28}$/.test(cleaned)) {
    return null;
  }
  // Reject bare 11-digit BD mobile numbers so phone numbers aren't mistaken for TrxIDs
  if (/^01[3-9]\d{8}$/.test(cleaned)) {
    return null;
  }
  return cleaned;
}

function parseMfsSubmissionText(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return { senderNumber: null, trxId: null };

  const singlePhone = normalizeBdPhoneNumber(text);
  if (singlePhone) {
    return { senderNumber: singlePhone, trxId: null };
  }

  const ignoredLabels = new Set([
    'NUMBER',
    'SENDER',
    'FROM',
    'PHONE',
    'MOBILE',
    'BKASH',
    'NAGAD',
    'TRXID',
    'TXID',
    'TRX',
    'TX',
    'ID',
    'SEND',
    'MONEY',
  ]);

  const rawTokens = text
    .split(/[\s,;|/\r\n]+/)
    .map((t) => t.replace(/^[:=#-]+|[:=#-]+$/g, '').trim())
    .filter(Boolean);

  let senderNumber = null;
  let trxId = null;

  for (const tok of rawTokens) {
    const stripped = tok.replace(/^(?:number|sender|from|phone|mobile|trxid|txid|trx|tx|id)\s*[:=#-]/i, '');
    if (!stripped) continue;
    if (ignoredLabels.has(stripped.toUpperCase())) continue;

    if (!senderNumber) {
      const maybePhone = normalizeBdPhoneNumber(stripped);
      if (maybePhone) {
        senderNumber = maybePhone;
        continue;
      }
    }

    if (!trxId) {
      const maybeTrx = normalizeMfsTrxId(stripped);
      if (maybeTrx) {
        trxId = maybeTrx;
      }
    }
  }

  return { senderNumber, trxId };
}

/**
 * Calculates tiered pricing for a product (e.g. min 5: 5-10 standard, 11-Unlimited bulk).
 */
function calculateProductPricing(quantity, product = {}) {
  const qty = Number(quantity);
  const minQty = Math.max(1, Number(product.min_qty ?? 5));
  const maxQty = Math.max(minQty, Number(product.max_qty ?? UNLIMITED_QTY));
  const bulkMinQty = Math.max(minQty + 1, Number(product.bulk_min_qty ?? 11));
  const standardPriceStr = String(product.standard_price_usdt ?? '6.00');
  const bulkPriceStr = String(product.bulk_price_usdt ?? '4.00');

  if (!Number.isInteger(qty) || qty < minQty || qty > maxQty) {
    const unitWord = minQty === 1 ? 'account' : 'accounts';
    throw new Error(
      isUnlimitedQty(maxQty)
        ? `Minimum order is ${minQty} ${unitWord}.`
        : `Minimum order is ${minQty} ${unitWord} (allowed range: ${minQty}–${maxQty}).`
    );
  }

  const standardE8 = parseUsdtToE8(standardPriceStr);
  const bulkE8 = parseUsdtToE8(bulkPriceStr);
  const isBulk = qty >= bulkMinQty;
  const unitPriceE8 = isBulk ? bulkE8 : standardE8;
  const totalE8 = unitPriceE8 * BigInt(qty);
  const regularTotalE8 = standardE8 * BigInt(qty);
  const savingsE8 = regularTotalE8 > totalE8 ? regularTotalE8 - totalE8 : 0n;

  const bulkMinTotalE8 = bulkE8 * BigInt(bulkMinQty);
  const showBulkUpgradeTip = !isBulk && totalE8 >= bulkMinTotalE8;

  return {
    quantity: qty,
    minQty,
    bulkMinQty,
    maxQty,
    isBulk,
    unitPriceE8,
    totalE8,
    savingsE8,
    unitPriceFormatted: formatE8ToUsdt(unitPriceE8, 2),
    totalFormatted: formatE8ToUsdt(totalE8, 2),
    savingsFormatted: formatE8ToUsdt(savingsE8, 2),
    bulkMinTotalFormatted: formatE8ToUsdt(bulkMinTotalE8, 2),
    bulkPriceFormatted: formatE8ToUsdt(bulkE8, 2),
    standardPriceFormatted: formatE8ToUsdt(standardE8, 2),
    showBulkUpgradeTip,
  };
}

function formatTimestampUtc(ms) {
  if (!ms) return 'N/A';
  const d = new Date(Number(ms));
  if (Number.isNaN(d.getTime())) return 'N/A';
  return d.toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, ' UTC');
}

function formatRemainingTime(expiresAtMs) {
  const diffMs = Number(expiresAtMs) - Date.now();
  if (diffMs <= 0) return 'Expired';
  const mins = Math.floor(diffMs / 60000);
  const secs = Math.floor((diffMs % 60000) / 1000);
  return mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;
}

module.exports = {
  E8,
  UNLIMITED_QTY,
  isUnlimitedQty,
  formatQtyUpper,
  formatQtyRange,
  escapeHtml,
  parseUsdtToE8,
  formatE8ToUsdt,
  calculateBdtFromUsdt,
  formatBdtDisplay,
  normalizeBdPhoneNumber,
  normalizeMfsTrxId,
  parseMfsSubmissionText,
  calculateProductPricing,
  formatTimestampUtc,
  formatRemainingTime,
};
