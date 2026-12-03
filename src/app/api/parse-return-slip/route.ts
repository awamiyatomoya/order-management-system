import { recognizeWithCloudVision } from "@/lib/google-cloud-vision-ocr";
import { prepareImageForOcr, renderPdfPagesForOcr, type PdfPageImage } from "@/lib/pdf-page-images";
import {
  parseReturnSlipText,
  type ParsedReturnSlipPage,
  type ParseReturnSlipResponse,
} from "@/lib/return-slip";
import { requirePermission } from "@/lib/supabase/auth-actions";
import { createServerSupabaseClient } from "@/lib/supabase/server";

// 返品伝票（スキャンPDFや写真）を読み取る。
// - ファイルを受け取った場合: 原本をStorageに保存し、最初の数ページを読み取る。
// - 保存済みのパスとページ番号を受け取った場合: 続きのページを読み取る。
// /api/* は認証ゲートの対象外なので、このルートの中で権限を確認する。

export const runtime = "nodejs";
export const maxDuration = 60;
export const dynamic = "force-dynamic";

const BUCKET = "return-slips";
/** 1回の呼び出しで読み取るページ数。処理時間の上限（60秒）に収めるため小分けにする。 */
const PAGES_PER_REQUEST = 4;
const MAX_FILE_BYTES = 4 * 1024 * 1024;

function fail(message: string, status: number) {
  return Response.json({ ok: false, message } satisfies ParseReturnSlipResponse, { status });
}

function sanitizeFileName(name: string) {
  const normalized = name.normalize("NFKC").replace(/[^A-Za-z0-9._-]/g, "_");

  return normalized.replace(/_+/g, "_").slice(-80) || "return-slip";
}

function isPdf(contentType: string, fileName: string) {
  return contentType === "application/pdf" || fileName.toLowerCase().endsWith(".pdf");
}

export async function POST(request: Request) {
  const access = await requirePermission("returns", "create");

  if (!access.ok) {
    return fail(access.message, 403);
  }

  const supabase = createServerSupabaseClient();

  try {
    let buffer: Buffer;
    let storagePath: string;
    let fileName: string;
    let contentType: string;
    let pages: number[] | undefined;

    if (request.headers.get("content-type")?.includes("application/json")) {
      // 続きのページ: 保存済みの原本を読み直す。
      const body = (await request.json()) as { storagePath?: unknown; pages?: unknown };

      if (typeof body.storagePath !== "string" || !/^[A-Za-z0-9._/-]+$/.test(body.storagePath)) {
        return fail("読み取るファイルを指定してください。", 400);
      }

      if (
        !Array.isArray(body.pages) ||
        body.pages.length === 0 ||
        !body.pages.every((page) => Number.isInteger(page) && page >= 1)
      ) {
        return fail("読み取るページを指定してください。", 400);
      }

      storagePath = body.storagePath;
      pages = body.pages as number[];
      fileName = storagePath.split("/").pop() ?? "";

      const download = await supabase.storage.from(BUCKET).download(storagePath);

      if (download.error) {
        return fail(`保存した原本を読めませんでした: ${download.error.message}`, 404);
      }

      contentType = download.data.type;
      buffer = Buffer.from(await download.data.arrayBuffer());
    } else {
      const formData = await request.formData();
      const file = formData.get("file");

      if (!(file instanceof File)) {
        return fail("返品伝票のファイルを選んでください。", 400);
      }

      if (file.size > MAX_FILE_BYTES) {
        return fail("ファイルが4MBを超えています。ページを分けてアップロードしてください。", 413);
      }

      contentType = file.type || "application/pdf";

      if (!isPdf(contentType, file.name) && !["image/jpeg", "image/png"].includes(contentType)) {
        return fail("PDF、JPEG、PNG のいずれかをアップロードしてください。", 400);
      }

      const arrayBuffer = await file.arrayBuffer();

      buffer = Buffer.from(arrayBuffer);
      fileName = file.name;
      storagePath = `${new Date().toISOString().slice(0, 10)}/${crypto.randomUUID()}-${sanitizeFileName(file.name)}`;

      // 原本を残す。リクエスト由来の File をそのまま渡すと Vercel 上で失敗することがあるので、バイト列で送る。
      const upload = await supabase.storage.from(BUCKET).upload(storagePath, arrayBuffer, {
        contentType: isPdf(contentType, file.name) ? "application/pdf" : contentType,
        upsert: false,
      });

      if (upload.error) {
        return fail(`原本を保存できませんでした: ${upload.error.message}`, 500);
      }
    }

    let totalPages = 1;
    let images: PdfPageImage[];

    if (isPdf(contentType, fileName)) {
      const rendered = await renderPdfPagesForOcr(buffer, { pages, maxPages: PAGES_PER_REQUEST });

      totalPages = rendered.total;
      images = rendered.images;
    } else {
      images = [{ page: 1, data: await prepareImageForOcr(buffer) }];
    }

    // ページごとの文字列が要るので、1ページずつ読み取る。
    const results = await Promise.all(
      images.map(async (image): Promise<ParsedReturnSlipPage> => {
        const { text } = await recognizeWithCloudVision([image.data]);

        return { page: image.page, text, parsed: parseReturnSlipText(text) };
      }),
    );

    return Response.json({
      ok: true,
      storagePath,
      fileName,
      totalPages,
      pages: results.sort((a, b) => a.page - b.page),
    } satisfies ParseReturnSlipResponse);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    return fail(`返品伝票の読み取り中にエラーが発生しました: ${message}`, 500);
  }
}
