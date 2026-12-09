/**
 * PDF 页码盖章：在 Chrome 打印完成后给每一页写入居中的 `N/M` 数字页码。
 *
 * 页码由文档层承载，附图图片不再绘制页码。`pdf-lib` 负责读取、写入并重新保存
 * 同一个 PDF；盖章失败时调用方保留原 PDF 并给出 warning，不阻断 HTML。
 * @module @deepseek-ai/dsh-patent-document/document/pdfPageNumbers
 */

import { readFile } from 'node:fs/promises'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'

/** 页码盖章选项。 */
export type PdfPageNumberOptions = {
  /** 页码基线距页底的毫米数；默认 10。 */
  bottomMarginMm?: number
  /** 页码字号（磅）；默认 9。 */
  fontSizePt?: number
  /**
   * 是否把 `N/M` 写进 PDF；模板自带页脚页码时传 `false`，只读取页数供 HTML 回填。
   * 默认 `true`。
   */
  stamp?: boolean
}

/** 页码盖章结果。 */
export type PdfPageNumberResult =
  | { ok: true; pageCount: number }
  | { ok: false; error: string }

/** 毫米到 PDF 点（1/72 英寸）的换算。 */
const MM_TO_PT = 72 / 25.4

/**
 * 给 PDF 每一页底部居中写入 `N/M` 页码，并原地原子替换文件。
 *
 * 数字与斜杠只使用 Helvetica 的标准字形，不嵌入中文字体。文件损坏或加密时
 * 返回 `ok: false`，调用方保留未修改的 PDF。
 * @param pdfPath - 待盖章 PDF 的绝对路径。
 * @param options - 页边距（毫米）与字号（磅）；缺省 10 mm、9 pt。
 * @returns 成功时的页数，或失败原因。
 */
export async function stampPdfPageNumbers(
  pdfPath: string,
  options: PdfPageNumberOptions = {},
): Promise<PdfPageNumberResult> {
  try {
    const bytes = await readFile(pdfPath)
    const document = await PDFDocument.load(bytes)
    const font = await document.embedFont(StandardFonts.Helvetica)
    const size = options.fontSizePt ?? 9
    const baseline = (options.bottomMarginMm ?? 10) * MM_TO_PT
    const pages = document.getPages()
    if (options.stamp !== false) {
      pages.forEach((page, index) => {
        const text = `${index + 1}/${pages.length}`
        const width = font.widthOfTextAtSize(text, size)
        page.drawText(text, {
          x: (page.getWidth() - width) / 2,
          y: baseline,
          size,
          font,
          color: rgb(0, 0, 0),
        })
      })
      const stamped = await document.save()
      await writeFileAtomic(pdfPath, stamped, { mode: 0o644 })
    }
    return { ok: true, pageCount: pages.length }
  } catch (error) {
    /* v8 ignore next -- readFile/PDFDocument 只抛 Error；非 Error 是防御性文案。 */
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}
