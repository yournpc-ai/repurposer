// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { createRef } from "react"
import { I18nextProvider } from "react-i18next"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { createI18n } from "@/lib/i18n"
import { DemoCard, DemoGallery } from "./DemoGallery"

const i18n = createI18n("en")
const play = vi.fn().mockResolvedValue(undefined)

const SAMPLE_API_ITEMS = [
  {
    id: "demo-1",
    slug: "product-promo-kaggle-editorial",
    section: "website",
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
    section: "opinion-talking-head",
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

it("loads featured demos dynamically in API order, filters non-featured out of Discover, and selects templates cleanly", async () => {
  const onPrefill = gallery()
  const tabs = screen.getAllByRole("radio")
  expect(tabs.map(tab => tab.textContent)).toEqual([
    "Discover", "Templates", "Product Promo", "Text Animation", "Knowledge Explainer", "Talking Head",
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
  expect(onPrefill).toHaveBeenCalledWith("Make a square promo film for [website URL]", null)

  fireEvent.keyDown(tabs[0], { key: "ArrowRight" })
  expect(tabs[1].getAttribute("aria-checked")).toBe("true")
  expect(screen.getByText("No templates available yet.")).toBeTruthy()
  expect(screen.queryByRole("article")).toBeNull()
})

it("shows Chinese localized title and prompt when locale is zh, and includes non-featured demos in their category shelf", async () => {
  const onPrefill = gallery("zh")
  const cards = await screen.findAllByRole("article")
  expect(within(cards[0]).getByRole("button", { name: "使用提示词 · 方版社论风官网宣传" })).toBeTruthy()
  fireEvent.click(within(cards[0]).getByRole("button", { name: "使用提示词 · 方版社论风官网宣传" }))
  expect(onPrefill).toHaveBeenCalledWith("给 [网址] 做一部方版宣传片", null)

  fireEvent.click(screen.getByRole("radio", { name: "产品宣传" }))
  await waitFor(() => {
    expect(screen.getAllByRole("article")).toHaveLength(3)
  })
})

it.each([
  ["Product Promo", ["Product launches", "Website promos", "Walkthroughs"]],
  ["Text Animation", ["Manifestos & announcements", "Ideas & quotes"]],
  ["Knowledge Explainer", ["Concepts & principles", "Research & reports"]],
  ["Talking Head", ["Perspectives", "Interviews & lectures"]],
] as const)("shows the %s subnavigation and its matching shelves", async (name, labels) => {
  gallery()
  await screen.findAllByRole("article")
  fireEvent.click(screen.getByRole("radio", { name }))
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
    render(<I18nextProvider i18n={i18n}><DemoCard demo={demo} onPrefill={onPrefill} /></I18nextProvider>)
    expect(screen.getByRole("article").classList.contains(aspectClass)).toBe(true)
    expect(screen.getByText("Template")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Use template · Sample" }))
    expect(onPrefill).toHaveBeenCalledWith(demo)
  },
)
