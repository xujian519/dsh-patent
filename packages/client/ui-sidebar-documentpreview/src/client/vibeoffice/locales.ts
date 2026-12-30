/** Locale-owned VibeOffice read-only preview labels and status text. */

/** Chinese dictionary and the shared key set. */
export const zh = {
  title: '文档预览',
  frame: '文档预览（VibeOffice）',
  loading: '文档渲染中...',
  failed: '无法显示此文档预览：{message}',
  timeout: '渲染超时',
  failedGeneric: '渲染失败',
  failedEngineNotReady: '文档预览引擎未能就绪',
  failedUnreadable: '无法读取文档内容',
  failedMissingBytes: '未收到文档数据',
  retry: '重试',
} satisfies Record<string, string>

/** Translation keys shared by every VibeOffice preview dictionary. */
type VibeOfficePreviewKey = keyof typeof zh

/** English dictionary. */
export const en = {
  title: 'Document preview',
  frame: 'Document preview (VibeOffice)',
  loading: 'Rendering document...',
  failed: 'Cannot display this document preview: {message}',
  timeout: 'Rendering timed out',
  failedGeneric: 'Rendering failed',
  failedEngineNotReady: 'The document preview engine did not become ready',
  failedUnreadable: 'The document could not be read',
  failedMissingBytes: 'The document bytes are missing',
  retry: 'Retry',
} satisfies Record<VibeOfficePreviewKey, string>

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** VibeOffice read-only document preview labels and status text. */
    sidebarVibeOffice: VibeOfficePreviewKey
  }
}

/** Japanese dictionary. */
export const ja = {
  'title': 'ドキュメントプレビュー',
  'frame': 'ドキュメントプレビュー（VibeOffice）',
  'loading': 'ドキュメントをレンダリング中...',
  'failed': 'このドキュメントプレビューを表示できません: {message}',
  'timeout': 'レンダリングがタイムアウトしました',
  'failedGeneric': 'レンダリングに失敗しました',
  'failedEngineNotReady': 'ドキュメントプレビューエンジンの準備ができませんでした',
  'failedUnreadable': 'ドキュメントを読み込めませんでした',
  'failedMissingBytes': 'ドキュメントのデータがありません',
  'retry': '再試行',
} satisfies Record<keyof typeof en, string>

/** Spanish dictionary. */
export const es = {
  title: 'Vista previa del documento',
  frame: 'Vista previa del documento (VibeOffice)',
  loading: 'Representando documento...',
  failed: 'No se puede mostrar esta vista previa del documento: {message}',
  timeout: 'Se agotó el tiempo de representación',
  failedGeneric: 'Error de representación',
  failedEngineNotReady: 'El motor de vista previa del documento no está listo',
  failedUnreadable: 'No se pudo leer el documento',
  failedMissingBytes: 'Faltan los datos del documento',
  retry: 'Reintentar',
} satisfies Record<keyof typeof en, string>

/** French dictionary. */
export const fr = {
  title: 'Aperçu du document',
  frame: 'Aperçu du document (VibeOffice)',
  loading: 'Rendu du document...',
  failed: "Impossible d'afficher cet aperçu du document : {message}",
  timeout: 'Le rendu a expiré',
  failedGeneric: 'Le rendu a échoué',
  failedEngineNotReady: "Le moteur d'aperçu du document n'est pas prêt",
  failedUnreadable: 'Impossible de lire le document',
  failedMissingBytes: 'Les données du document sont absentes',
  retry: 'Réessayer',
} satisfies Record<keyof typeof en, string>

/** German dictionary. */
export const de = {
  title: 'Dokumentvorschau',
  frame: 'Dokumentvorschau (VibeOffice)',
  loading: 'Dokument wird gerendert...',
  failed: 'Diese Dokumentvorschau kann nicht angezeigt werden: {message}',
  timeout: 'Zeitüberschreitung beim Rendern',
  failedGeneric: 'Rendern fehlgeschlagen',
  failedEngineNotReady: 'Die Dokumentvorschau-Engine ist nicht bereit',
  failedUnreadable: 'Das Dokument konnte nicht gelesen werden',
  failedMissingBytes: 'Die Dokumentdaten fehlen',
  retry: 'Erneut versuchen',
} satisfies Record<keyof typeof en, string>

/** Russian dictionary. */
export const ru = {
  title: 'Предпросмотр документа',
  frame: 'Предпросмотр документа (VibeOffice)',
  loading: 'Отрисовка документа…',
  failed: 'Не удалось отобразить предпросмотр документа: {message}',
  timeout: 'Время отрисовки истекло',
  failedGeneric: 'Ошибка отрисовки',
  failedEngineNotReady: 'Движок предпросмотра документа не готов',
  failedUnreadable: 'Не удалось прочитать документ',
  failedMissingBytes: 'Отсутствуют данные документа',
  retry: 'Повторить',
} satisfies Record<keyof typeof en, string>

/** Portuguese dictionary. */
export const pt = {
  title: 'Visualização do documento',
  frame: 'Visualização do documento (VibeOffice)',
  loading: 'Renderizando documento...',
  failed: 'Não é possível exibir esta visualização do documento: {message}',
  timeout: 'Tempo limite de renderização esgotado',
  failedGeneric: 'Falha na renderização',
  failedEngineNotReady: 'O mecanismo de visualização do documento não está pronto',
  failedUnreadable: 'Não foi possível ler o documento',
  failedMissingBytes: 'Os dados do documento estão ausentes',
  retry: 'Tentar novamente',
} satisfies Record<keyof typeof en, string>
