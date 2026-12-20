// 按需加载的重依赖：PDF.js（含内联 worker）与 mammoth。
// 主 bundle 不再静态引用这些库，只有用户真正选择 PDF/DOCX 附件时才注入本脚本。
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import * as pdfjsWorker from 'pdfjs-dist/legacy/build/pdf.worker.mjs';
import mammoth from 'mammoth/mammoth.browser.min.js';

globalThis.pdfjsWorker = pdfjsWorker;
globalThis.WanwanDocReaders = { pdfjs, mammoth };
