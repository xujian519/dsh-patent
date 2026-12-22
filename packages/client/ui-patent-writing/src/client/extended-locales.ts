/** Material filtering, revision comparison, and pane-resize locale additions. */

/** Chinese extended workbench dictionary. */
export const extraZh = {
  'materials.filterPlaceholder': '筛选材料名称或路径',
  'materials.filterEmpty': '没有匹配的材料。',
  'compare.heading': '版本对照',
  'compare.left': '版本 A',
  'compare.right': '版本 B',
  'compare.noVersions': '至少需要两个已提交版本才能对照。',
  'compare.same': '两个版本文稿内容一致。',
  'compare.different': '两个版本文稿内容不同。',
  'layout.resizeNavigation': '调整导航栏宽度',
  'layout.resizeMaterial': '调整材料栏宽度',
} as const

/** English extended workbench dictionary. */
export const extraEn: Record<keyof typeof extraZh, string> = {
  'materials.filterPlaceholder': 'Filter material names or paths',
  'materials.filterEmpty': 'No matching materials.',
  'compare.heading': 'Version comparison',
  'compare.left': 'Version A',
  'compare.right': 'Version B',
  'compare.noVersions': 'At least two committed versions are needed for comparison.',
  'compare.same': 'The two revisions have identical document text.',
  'compare.different': 'The two revisions have different document text.',
  'layout.resizeNavigation': 'Resize navigation pane',
  'layout.resizeMaterial': 'Resize material pane',
}

/** Japanese extended workbench dictionary. */
export const extraJa: Record<keyof typeof extraZh, string> = {
  'materials.filterPlaceholder': '資料名またはパスで絞り込む',
  'materials.filterEmpty': '一致する資料はありません。',
  'compare.heading': 'リビジョン比較',
  'compare.left': 'リビジョン A',
  'compare.right': 'リビジョン B',
  'compare.noVersions': '比較には少なくとも 2 つの確定リビジョンが必要です。',
  'compare.same': '2 つのリビジョンの文書テキストは同一です。',
  'compare.different': '2 つのリビジョンの文書テキストは異なります。',
  'layout.resizeNavigation': 'ナビゲーション ペインの幅を変更',
  'layout.resizeMaterial': '資料ペインの幅を変更',
}

/** Spanish extended workbench dictionary. */
export const extraEs: Record<keyof typeof extraZh, string> = {
  'materials.filterPlaceholder': 'Filtrar nombres o rutas de materiales',
  'materials.filterEmpty': 'No hay materiales coincidentes.',
  'compare.heading': 'Comparación de versiones',
  'compare.left': 'Versión A',
  'compare.right': 'Versión B',
  'compare.noVersions': 'Se necesitan al menos dos versiones confirmadas para comparar.',
  'compare.same': 'Las dos revisiones tienen el mismo texto.',
  'compare.different': 'Las dos revisiones tienen textos diferentes.',
  'layout.resizeNavigation': 'Cambiar el ancho del panel de navegación',
  'layout.resizeMaterial': 'Cambiar el ancho del panel de materiales',
}

/** French extended workbench dictionary. */
export const extraFr: Record<keyof typeof extraZh, string> = {
  'materials.filterPlaceholder': 'Filtrer les noms ou chemins des pièces',
  'materials.filterEmpty': 'Aucune pièce correspondante.',
  'compare.heading': 'Comparaison de versions',
  'compare.left': 'Version A',
  'compare.right': 'Version B',
  'compare.noVersions': 'Au moins deux versions validées sont nécessaires pour comparer.',
  'compare.same': 'Les deux révisions ont le même texte.',
  'compare.different': 'Les deux révisions ont des textes différents.',
  'layout.resizeNavigation': 'Redimensionner le panneau de navigation',
  'layout.resizeMaterial': 'Redimensionner le panneau des pièces',
}

/** German extended workbench dictionary. */
export const extraDe: Record<keyof typeof extraZh, string> = {
  'materials.filterPlaceholder': 'Materialnamen oder Pfade filtern',
  'materials.filterEmpty': 'Keine passenden Materialien.',
  'compare.heading': 'Versionsvergleich',
  'compare.left': 'Version A',
  'compare.right': 'Version B',
  'compare.noVersions': 'Für den Vergleich sind mindestens zwei festgeschriebene Versionen erforderlich.',
  'compare.same': 'Die beiden Revisionen haben denselben Text.',
  'compare.different': 'Die beiden Revisionen haben unterschiedliche Texte.',
  'layout.resizeNavigation': 'Breite des Navigationsbereichs ändern',
  'layout.resizeMaterial': 'Breite des Materialbereichs ändern',
}

/** Russian extended workbench dictionary. */
export const extraRu: Record<keyof typeof extraZh, string> = {
  'materials.filterPlaceholder': 'Фильтровать названия или пути материалов',
  'materials.filterEmpty': 'Подходящих материалов нет.',
  'compare.heading': 'Сравнение ревизий',
  'compare.left': 'Ревизия A',
  'compare.right': 'Ревизия B',
  'compare.noVersions': 'Для сравнения нужны как минимум две зафиксированные ревизии.',
  'compare.same': 'Текст ревизий совпадает.',
  'compare.different': 'Текст ревизий различается.',
  'layout.resizeNavigation': 'Изменить ширину панели навигации',
  'layout.resizeMaterial': 'Изменить ширину панели материалов',
}

/** Portuguese extended workbench dictionary. */
export const extraPt: Record<keyof typeof extraZh, string> = {
  'materials.filterPlaceholder': 'Filtrar nomes ou caminhos de materiais',
  'materials.filterEmpty': 'Nenhum material correspondente.',
  'compare.heading': 'Comparação de versões',
  'compare.left': 'Versão A',
  'compare.right': 'Versão B',
  'compare.noVersions': 'São necessárias pelo menos duas versões confirmadas para comparar.',
  'compare.same': 'As duas revisões têm o mesmo texto.',
  'compare.different': 'As duas revisões têm textos diferentes.',
  'layout.resizeNavigation': 'Redimensionar o painel de navegação',
  'layout.resizeMaterial': 'Redimensionar o painel de materiais',
}
