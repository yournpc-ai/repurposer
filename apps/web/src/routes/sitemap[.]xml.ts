import { createFileRoute } from "@tanstack/react-router"

import { buildSitemapXml, fetchPublicShowcaseList } from "@/lib/publicShowcase"
import { SITE_URL } from "@/lib/publicSite"

async function buildSitemapResponse(method: "GET" | "HEAD"): Promise<Response> {
  const demos = await fetchPublicShowcaseList()
  const xml = buildSitemapXml(demos, SITE_URL)
  return new Response(method === "HEAD" ? null : xml, {
    status: 200,
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Cache-Control": "public, max-age=300, s-maxage=1800",
    },
  })
}

export const Route = createFileRoute("/sitemap.xml")({
  server: {
    handlers: {
      GET: () => buildSitemapResponse("GET"),
      HEAD: () => buildSitemapResponse("HEAD"),
    },
  },
})
