import path from "node:path";
import { pathToFileURL } from "node:url";
import { getPdfParseLoadOptions } from "@/lib/pdf-js-load-options";

// PDFのページをOCR用の画像にする（サーバー専用）。
// 発注書の読み取り（/api/parse-pdf）は先頭2ページしか画像にしないので、
// 全ページを読みたい返品伝票用に、ページを指定して画像にする処理をここに置く。

export type PdfPageImage = {
  page: number;
  data: Buffer;
};

function getPdfWorkerPath() {
  return pathToFileURL(
    path.join(process.cwd(), "node_modules/pdf-parse/dist/pdf-parse/esm/pdf.worker.mjs"),
  ).toString();
}

async function ensurePdfJsGlobals() {
  if (globalThis.DOMMatrix) {
    return;
  }

  const { DOMMatrix, Path2D, ImageData, Image } = await import("@napi-rs/canvas");
  Object.assign(globalThis, { DOMMatrix, Path2D, ImageData, Image });
}

/** 文字を読み取りやすいよう、グレースケール化とコントラスト調整をかける。 */
export async function prepareImageForOcr(image: Buffer) {
  const sharp = (await import("sharp")).default;

  return sharp(image).grayscale().normalize().sharpen().png().toBuffer();
}

/**
 * PDFの指定ページを画像にする。pages を省くと先頭から maxPages ページ。
 * 戻り値の total はPDF全体のページ数。
 */
export async function renderPdfPagesForOcr(
  buffer: Buffer,
  options: { pages?: number[]; maxPages: number },
): Promise<{ total: number; images: PdfPageImage[] }> {
  await ensurePdfJsGlobals();

  const { PDFParse } = await import("pdf-parse");

  PDFParse.setWorker(getPdfWorkerPath());

  const parser = new PDFParse(getPdfParseLoadOptions(buffer));

  try {
    const result = await parser.getScreenshot({
      ...(options.pages && options.pages.length > 0
        ? { partial: options.pages.slice(0, options.maxPages) }
        : { first: options.maxPages }),
      scale: 3,
      imageDataUrl: false,
      imageBuffer: true,
    });
    const images = await Promise.all(
      result.pages.map(async (page) => ({
        page: page.pageNumber,
        data: await prepareImageForOcr(Buffer.from(page.data)),
      })),
    );

    return { total: result.total, images };
  } finally {
    await parser.destroy();
  }
}
