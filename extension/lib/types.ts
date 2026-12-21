// 与 docs-site/api.md 对应的最小 DTO 子集，只声明扩展真正读取的字段。

export interface LinkDTO {
  id: number
  title: string
  url: string
  description: string | null
  iconUrl: string | null
  categoryId: number
  isPrivate: boolean
}

export interface CategoryDTO {
  id: number
  name: string
  isPrivate: boolean
  links: LinkDTO[]
}

export interface GroupDTO {
  id: number
  name: string
  isPrivate: boolean
  links: LinkDTO[]
  categories: CategoryDTO[]
}

export interface HomeResponse {
  groups: GroupDTO[]
}

export interface MeResponse {
  auth: 'guest' | 'admin'
}

export interface MetaResult {
  resolvedUrl: string
  title: string
  description: string
  iconPath?: string | null
}

export interface CreateLinkInput {
  categoryId: number
  title: string
  url: string
  description?: string | null
  iconPath?: string | null
  isPrivate?: boolean
}

export interface BatchCreateLinkInput {
  title: string
  url: string
}

export interface BatchCreateLinkResult {
  createdCount: number
  skippedCount: number
}
