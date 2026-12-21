import { normalizeBaseUrl } from './settings'
import type {
  BatchCreateLinkInput,
  BatchCreateLinkResult,
  CreateLinkInput,
  HomeResponse,
  LinkDTO,
  MeResponse,
  MetaResult,
} from './types'

export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly field?: string

  constructor(status: number, code: string, message: string, field?: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.field = field
  }
}

export interface ApiConfig {
  baseUrl: string
  token: string
  fetchImpl?: typeof fetch
}

type RequestOptions = {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'
  body?: unknown
}

const REQUEST_TIMEOUT_MS = 15_000

// 令牌走 Authorization 头，CSRF 检查只针对 Cookie 会话，因此无需处理来源校验。
export function createApi(config: ApiConfig) {
  const base = normalizeBaseUrl(config.baseUrl)
  const token = config.token.trim()
  const fetchImpl = config.fetchImpl ?? globalThis.fetch

  if (!base) throw new ApiError(0, 'invalid_base_url', '服务地址无效，请检查后重试')
  if (!token) throw new ApiError(0, 'missing_token', '未填写 API 令牌')

  async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const hasBody = options.body !== undefined
    let res: Response
    try {
      res = await fetchImpl(`${base}${path}`, {
        method: options.method ?? 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
          ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
        },
        body: hasBody ? JSON.stringify(options.body) : undefined,
        credentials: 'omit',
        cache: 'no-store',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
    } catch (error) {
      const timeout = error instanceof DOMException && error.name === 'TimeoutError'
      throw new ApiError(0, 'network_error', timeout ? '请求超时，请稍后重试' : '无法连接服务，请检查地址与网络')
    }

    if (res.status === 204) return undefined as T

    const text = await res.text()
    let data: unknown = null
    if (text) {
      try {
        data = JSON.parse(text)
      } catch {
        throw new ApiError(res.status, 'invalid_response', '服务返回了无法识别的数据')
      }
    }

    if (!res.ok) {
      const detail = (data as { error?: { code?: string; message?: string; field?: string } } | null)?.error ?? {}
      throw new ApiError(
        res.status,
        detail.code ?? 'unknown',
        detail.message ?? errorMessage(res.status),
        detail.field,
      )
    }
    return data as T
  }

  return {
    me: () => request<MeResponse>('/api/me'),
    home: () => request<HomeResponse>('/api/home'),
    createLink: (body: CreateLinkInput) =>
      request<LinkDTO>('/api/links', { method: 'POST', body }),
    batchCreateLinks: (categoryId: number, links: BatchCreateLinkInput[]) =>
      request<BatchCreateLinkResult>('/api/links/batch-create', {
        method: 'POST',
        body: { categoryId, links },
      }),
    fetchMeta: (url: string) =>
      request<MetaResult>('/api/meta', { method: 'POST', body: { url } }),
    updateLink: (
      id: number,
      body: { title?: string; url?: string; description?: string | null; categoryId?: number; isPrivate?: boolean },
    ) => request<LinkDTO>(`/api/links/${id}`, { method: 'PATCH', body }),
    deleteLink: (id: number) => request<void>(`/api/links/${id}`, { method: 'DELETE' }),
    updateCategory: (id: number, body: { name?: string; isPrivate?: boolean }) =>
      request<{ id: number; name: string }>(`/api/categories/${id}`, { method: 'PATCH', body }),
    deleteCategory: (
      id: number,
      options: { links: 'delete' | 'move'; moveToCategoryId?: number },
    ) => {
      const query = new URLSearchParams({ links: options.links })
      if (options.moveToCategoryId) query.set('moveToCategoryId', String(options.moveToCategoryId))
      return request<void>(`/api/categories/${id}?${query.toString()}`, { method: 'DELETE' })
    },
  }
}

function errorMessage(status: number): string {
  if (status === 401) return '令牌无效或已失效，请在扩展设置中更新'
  if (status === 403) return '没有管理权限'
  if (status === 404) return '接口不存在，请确认服务地址是否正确'
  return '请求失败，请稍后重试'
}

// 用于界面提示：优先展示服务端返回的中文说明。
export function errorText(error: unknown): string {
  if (error instanceof ApiError) return error.message
  if (error instanceof Error) return error.message
  return '操作失败，请稍后重试'
}
