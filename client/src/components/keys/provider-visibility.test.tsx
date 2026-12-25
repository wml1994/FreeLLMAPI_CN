// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { I18nProvider } from '@/i18n'
import { AddKeyForm } from './add-key-form'
import { AddModelDialog } from './add-model-dialog'
import { LISTED_PLATFORMS, PLATFORMS } from './shared'

vi.mock('@/lib/api', () => ({ apiFetch: vi.fn(async () => []) }))
vi.mock('@/components/model-combobox', () => ({
  ModelCombobox: ({ options, ariaLabel }: { options: { value: string; label: string }[]; ariaLabel: string }) => (
    <select aria-label={ariaLabel}>{options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select>
  ),
}))
vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogPopup: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
  DialogClose: ({ children }: { children: ReactNode }) => <button>{children}</button>,
}))

let root: Root, container: HTMLDivElement, client: QueryClient
beforeEach(() => {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container)
})
afterEach(() => { act(() => root.unmount()); client.clear(); container.remove() })
async function mount(component: ReactNode) {
  await act(async () => root.render(<MemoryRouter><QueryClientProvider client={client}>
    <I18nProvider initialLocale="en">{component}</I18nProvider>
  </QueryClientProvider></MemoryRouter>))
}

// Foreign providers were removed from the built-in catalog; every remaining
// entry is domestic (or local) and therefore listed in all shared pickers.
it('lists every platform with usable label/url metadata in all shared new-provider choices', () => {
  expect(PLATFORMS.length).toBeGreaterThan(0)
  expect(LISTED_PLATFORMS).toEqual(PLATFORMS)
  for (const p of PLATFORMS) {
    expect(p.label, p.value).toBeTruthy()
    expect(p.url, p.value).toMatch(/^https:\/\//)
  }
})

it('offers the domestic providers in the add-key picker and omits removed foreign ones', async () => {
  await mount(<AddKeyForm onSuccess={() => {}} />)
  const options = [...container.querySelectorAll('option')].map(option => option.value)
  for (const platform of ['zhipu', 'modelscope', 'siliconflow', 'siliconflowcn', 'qianfan', 'volcengine', 'longcat', 'xfyun', 'qiniu', 'antdigital', 'teleai', 'scnet', 'xfmaas', 'tokenhub', 'bailian', 'ollama']) {
    expect(options, platform).toContain(platform)
  }
  for (const platform of ['openrouter', 'cloudflare', 'nvidia', 'google', 'mistral', 'cohere', 'kilo', 'groq', 'apify', 'huggingface']) {
    expect(options, platform).not.toContain(platform)
  }
})

it('offers the domestic providers in the add-model picker and omits removed foreign ones', async () => {
  await mount(<AddModelDialog open onOpenChange={() => {}} />)
  const options = [...container.querySelectorAll('#provider-platform-select option')].map(option => (option as HTMLOptionElement).value)
  expect(options).toContain('zhipu')
  expect(options).toContain('volcengine')
  expect(options).not.toContain('openrouter')
  expect(options).not.toContain('cloudflare')
})
