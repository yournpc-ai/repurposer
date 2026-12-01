// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { createRef } from "react"
import { I18nextProvider } from "react-i18next"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { createI18n } from "@/lib/i18n"
import { DemoCard, DemoGallery } from "./DemoGallery"

const { launch, auth } = vi.hoisted(() => ({ launch: vi.fn(), auth: { isAuthenticated: true } }))
vi.mock("@/lib/auth-context", () => ({ useAuth: () => auth }))
vi.mock("@/lib/useProjectLaunch", () => ({ useProjectLaunch: () => ({ launch, launching: false }) }))

const i18n = createI18n("en")
const play = vi.fn().mockResolvedValue(undefined)

const SAMPLE_API_ITEMS = [
  {
    id: "demo-1",
    slug: "product-promo-kaggle-editorial",
    section: "website",
    category: "product-promo",
    aspect: "1:1",
    video_url: "https://example.com/kaggle.mp4",
    poster_url: "https://example.com/kaggle.webp",
    title: "Square Editorial Website Promo",
    title_zh: "方版社论风官网宣传",
    prompt: "Make a square promo film for [website URL]",
    prompt_zh: "给 [网址] 做一部方版宣传片",
    featured: true,
    sort_order: 10,
    template_reference: null,
  },
  {
    id: "demo-2",
    slug: "product-promo-legitevi",
    section: "product-launch",
    category: "product-promo",
    aspect: "16:9",
    video_url: "https://example.com/legitevi.mp4",
    poster_url: "/gallery/showcase/product-promo.webp",
    title: "Product Promo",
    title_zh: "产品宣传",
    prompt: "Make a promo film for [website URL]",
    prompt_zh: "给 [网址] 做一部宣传片",
    featured: true,
    sort_order: 20,
    template_reference: null,
  },
  {
    id: "demo-3",
    slug: "talking-head",
    section: "visual-talks",
    category: "explainers",
    aspect: "9:16",
    video_url: "/gallery/showcase/talking-head.mp4",
    poster_url: "/gallery/showcase/talking-head.webp",
    title: "Talking-head Motion",
    title_zh: "口播动效",
    prompt: "Talking point: [Topic]",
    prompt_zh: "口播主题：[主题]",
    featured: true,
    sort_order: 30,
    template_reference: null,
  },
  {
    id: "demo-4",
    slug: "product-promo-non-featured",
    section: "walkthrough",
    category: "product-promo",
    aspect: "16:9",
    video_url: "https://example.com/walkthrough.mp4",
    poster_url: null,
    title: "Walkthrough Only",
    title_zh: "仅操作演示",
    prompt: "Walkthrough: [Steps]",
    prompt_zh: "操作演示：[步骤]",
    featured: false,
    sort_order: 40,
    template_reference: null,
  },
]

beforeEach(() => {
  auth.isAuthenticated = true
  const observer = class { observe() {} disconnect() {} }
  vi.stubGlobal("ResizeObserver", observer)
  vi.stubGlobal("IntersectionObserver", observer)
  vi.stubGlobal("matchMedia", () => ({ matches: false }))
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ items: SAMPLE_API_ITEMS }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    ),
  )
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(play)
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); play.mockClear() })

function gallery(locale: "en" | "zh" = "en") {
  const onPrefill = vi.fn()
  const instance = locale === "en" ? i18n : createI18n("zh")
  render(<I18nextProvider i18n={instance}>
    <DemoGallery scrollRef={createRef<HTMLDivElement>()} onPrefill={onPrefill} />
  </I18nextProvider>)
  return onPrefill
}

it("loads featured prompts in API order and hides the empty Templates tab", async () => {
  const onPrefill = gallery()
  const tabs = await screen.findAllByRole("radio")
  expect(tabs.map(tab => tab.textContent)).toEqual([
    "Discover", "Product & Demo", "Explainers & Talks",
  ])
  expect(tabs[0].getAttribute("aria-checked")).toBe("true")
  const cards = await screen.findAllByRole("article")
  expect(cards).toHaveLength(3)
  expect(cards[0].classList.contains("aspect-square")).toBe(true)
  expect(cards[1].classList.contains("aspect-video")).toBe(true)
  expect(cards[2].classList.contains("aspect-[9/16]")).toBe(true)
  for (const card of cards) {
    expect(card.classList.contains("w-full")).toBe(true)
    expect(card.classList.contains("md:h-[15rem]")).toBe(true)
    expect(card.querySelector("video")?.classList.contains("object-cover")).toBe(true)
    expect(within(card).queryByText("Template")).toBeNull()
  }
  fireEvent.click(within(cards[0]).getByRole("button", { name: /Use prompt/ }))
  expect(onPrefill).toHaveBeenCalledWith("Make a square promo film for [website URL]")

  fireEvent.keyDown(tabs[0], { key: "ArrowRight" })
  expect(tabs[1].getAttribute("aria-checked")).toBe("true")
  expect(screen.getAllByRole("article")).toHaveLength(3)
  expect(screen.queryByRole("radio", { name: "Vlog" })).toBeNull()
})

it("shows Chinese localized title and prompt when locale is zh, and includes non-featured demos in their category shelf", async () => {
  const onPrefill = gallery("zh")
  const cards = await screen.findAllByRole("article")
  expect(within(cards[0]).getByRole("button", { name: "复用提示词 · 方版社论风官网宣传" })).toBeTruthy()
  fireEvent.click(within(cards[0]).getByRole("button", { name: "复用提示词 · 方版社论风官网宣传" }))
  expect(onPrefill).toHaveBeenCalledWith("给 [网址] 做一部方版宣传片")

  fireEvent.click(screen.getByRole("radio", { name: "产品与演示" }))
  await waitFor(() => {
    expect(screen.getAllByRole("article")).toHaveLength(3)
  })
})

it("shows only populated sections in catalog order", async () => {
  gallery()
  fireEvent.click(await screen.findByRole("radio", { name: "Product & Demo" }))
  const labels = ["Websites & brand films", "Product launches", "Picture-in-picture demos"]
  expect(within(screen.getByRole("navigation")).getAllByRole("button").map(el => el.textContent)).toEqual(labels)
  expect(screen.getAllByRole("heading").map(el => el.textContent)).toEqual(labels)
})

it("previews with sound on mouse hover, supports the volume button and mutes on leave", async () => {
  gallery()
  const card = (await screen.findAllByRole("article"))[0]
  const video = card.querySelector("video")!
  fireEvent.pointerEnter(card, { pointerType: "mouse" })
  expect(play).toHaveBeenCalledOnce()
  expect(video.muted).toBe(false)
  fireEvent.volumeChange(video)
  fireEvent.click(within(card).getByRole("button", { name: "Mute" }))
  expect(video.muted).toBe(true)
  fireEvent.volumeChange(video)
  fireEvent.click(within(card).getByRole("button", { name: "Play sound" }))
  expect(video.muted).toBe(false)
  fireEvent.pointerLeave(card)
  expect(video.muted).toBe(true)
})

it.each([["1:1", "aspect-square"], ["4:5", "aspect-[4/5]"]] as const)(
  "labels a bound %s card and preserves its exact reference", (aspect, aspectClass) => {
    const demo = {
      section: "website", title: "Sample", prompt: "Brief", src: "/sample.mp4", aspect,
      templateReference: { kind: "external" as const, skill_version_id: "test-only" },
    }
    const onPrefill = vi.fn()
    render(<I18nextProvider i18n={i18n}><DemoCard demo={demo} onSelect={onPrefill} /></I18nextProvider>)
    expect(screen.getByRole("article").classList.contains(aspectClass)).toBe(true)
    expect(screen.getByText("Template")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Use template · Sample" }))
    expect(onPrefill).toHaveBeenCalledWith(demo)
  },
)

it("opens numbered template inputs without prefilling the composer", async () => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  const onPrefill = vi.fn()
  const preview = { skill_version_id: "blueprint", name: "Brand film", video_spec: { fonts: [] },
    slots: [{ code: "[01]", kind: "text", label_en: "Headline", label_zh: "标题", slot_key: "headline" }] }
  vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify(preview)))
  auth.isAuthenticated = false
  const galleryView = () => <I18nextProvider i18n={i18n}><DemoGallery scrollRef={createRef()} onPrefill={onPrefill}
    initialDemos={[{ title: "Sample", section: "website", category: "product-promo", src: "/sample.mp4",
      prompt: "Keep out of composer", templateReference: { kind: "external", skill_version_id: "blueprint" } }]} /></I18nextProvider>
  const rendered = render(galleryView())
  fireEvent.click(screen.getByRole("button", { name: "Use template · Sample" }))
  expect(fetch).not.toHaveBeenCalled()
  auth.isAuthenticated = true
  rendered.rerender(galleryView())
  const input = await screen.findByLabelText("[01] Headline")
  fireEvent.change(input, { target: { value: "Launch day" } })
  fireEvent.click(screen.getByRole("button", { name: "Create film" }))
  expect(launch).toHaveBeenCalledWith(expect.objectContaining({
    skill: { kind: "external", skill_version_id: "blueprint" },
    templateSlots: { "[01]": { text: "Launch day" } },
  }))
  expect(onPrefill).not.toHaveBeenCalled()
})

it("reveals newly populated Vlog and Visual Craft families from the catalog response", async () => {
  const items = [...SAMPLE_API_ITEMS,
    { ...SAMPLE_API_ITEMS[1], id: "travel", category: "vlog", section: "travel", style_tag: "Film travel" },
    { ...SAMPLE_API_ITEMS[1], id: "layers", category: "visual-craft", section: "layered-masks" }]
  vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({ items })))
  gallery()
  await screen.findByRole("radio", { name: "Vlog" })
  expect(screen.getAllByRole("radio").map(r => r.textContent)).toEqual([
    "Discover", "Vlog", "Visual Craft", "Product & Demo", "Explainers & Talks",
  ])
  fireEvent.click(screen.getByRole("radio", { name: "Vlog" }))
  expect(screen.getByRole("button", { name: "Use prompt · Product Promo" })).toBeTruthy()
  expect(screen.queryByText(/Film travel/)).toBeNull()
  expect(screen.queryByText("Places & picture-in-picture")).toBeNull()
})

it.each([
  ["en", "Templates", "Use template", "Use prompt"],
  ["zh", "模板", "套用模板", "复用提示词"],
] as const)("keeps templates on a single dedicated shelf in %s", async (locale, label, useTemplate, usePrompt) => {
  const prompts = [
    ["vlog", "travel"], ["visual-craft", "layered-masks"],
    ["product-promo", "website"], ["explainers", "visual-talks"],
  ].map(([category, section]) => ({ ...SAMPLE_API_ITEMS[0], id: category, category, section }))
  const templates = prompts.map((prompt, index) => ({
    ...prompt, id: `template-${prompt.id}`, title: prompt.category, title_zh: prompt.category,
    featured: index === 0,
    template_reference: { kind: "external", skill_version_id: `version-${prompt.id}` },
  }))
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ items: [...prompts, ...templates] }))
  gallery(locale)

  const tabs = await screen.findAllByRole("radio")
  expect(tabs).toHaveLength(6)
  const templateTab = screen.getByRole("radio", { name: label })
  expect(tabs[1]).toBe(templateTab)
  for (const tab of tabs.filter(tab => tab !== templateTab)) {
    fireEvent.click(tab)
    expect(screen.getAllByRole("button", { name: new RegExp(`^${usePrompt} ·`) })).toHaveLength(tab === tabs[0] ? 4 : 1)
    expect(screen.queryByRole("button", { name: new RegExp(`^${useTemplate} ·`) })).toBeNull()
  }
  fireEvent.click(templateTab)
  expect(screen.queryByRole("navigation")).toBeNull()
  expect(screen.getAllByRole("article")).toHaveLength(templates.length)
  for (const template of templates) {
    expect(screen.getByRole("button", { name: `${useTemplate} · ${template.title}` })).toBeTruthy()
  }
})
