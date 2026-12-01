const { simd } = require('wasm-feature-detect');
const OEM = require('../../constants/OEM');

let TesseractCore = null;
/*
 * getCore is a sync function to load and return
 * TesseractCore.
 */
module.exports = async (oem, corePath, res) => {
  if (TesseractCore === null) {
    const statusText = 'loading tesseract core';
    res.progress({ status: statusText, progress: 0 });

    if (corePath) {
      try {
        TesseractCore = require(corePath);
      } catch (err) {
        // Fallback to simd/lstm detection below
      }
    }

    if (!TesseractCore) {
      const simdSupport = await simd();
      if (simdSupport) {
        if ([OEM.DEFAULT, OEM.LSTM_ONLY].includes(oem)) {
          TesseractCore = require('tesseract.js-core/tesseract-core-simd-lstm');
        } else {
          TesseractCore = require('tesseract.js-core/tesseract-core-simd');
        }
      } else if ([OEM.DEFAULT, OEM.LSTM_ONLY].includes(oem)) {
        TesseractCore = require('tesseract.js-core/tesseract-core-lstm');
      } else {
        TesseractCore = require('tesseract.js-core/tesseract-core');
      }
    }
    res.progress({ status: statusText, progress: 1 });
  }
  return TesseractCore;
};
