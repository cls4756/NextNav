import type { GroupDTO, LinkDTO } from './api'

export function categoryLinks(groups: GroupDTO[], categoryId: number): LinkDTO[] {
  for (const group of groups) {
    if (group.id === categoryId) return group.links
    const category = group.categories.find((item) => item.id === categoryId)
    if (category) return category.links
  }
  return []
}

export function reorderGroupLinks(groups: GroupDTO[], sourceId: number, targetId: number) {
  const source = groups.flatMap((group) => [
    ...group.links,
    ...group.categories.flatMap((category) => category.links),
  ]).find((link) => link.id === sourceId)
  if (!source || sourceId === targetId) return null
  const links = categoryLinks(groups, source.categoryId)
  const sourceIndex = links.findIndex((link) => link.id === sourceId)
  const targetIndex = links.findIndex((link) => link.id === targetId)
  if (sourceIndex < 0 || targetIndex < 0) return null

  const reordered = [...links]
  reordered.splice(sourceIndex, 1)
  reordered.splice(targetIndex, 0, source)
  const sorted = reordered.map((link, index) => ({ ...link, sort: (index + 1) * 10 }))
  return {
    categoryId: source.categoryId,
    ids: sorted.map((link) => link.id),
    groups: groups.map((group) => ({
      ...group,
      links: group.id === source.categoryId ? sorted : group.links,
      categories: group.categories.map((category) =>
        category.id === source.categoryId ? { ...category, links: sorted } : category,
      ),
    })),
  }
}
