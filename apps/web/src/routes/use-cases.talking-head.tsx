import { createFileRoute } from "@tanstack/react-router"

import {
  buildUseCaseHead,
  selectUseCaseFilms,
  UseCasePage,
} from "@/components/public/UseCasePage"
import { fetchPublicShowcaseList } from "@/lib/publicShowcase"
import { USE_CASES } from "@/lib/useCases"

const SPEC = USE_CASES["talking-head"]

export const Route = createFileRoute("/use-cases/talking-head")({
  loader: async ({ abortController }) => {
    const all = await fetchPublicShowcaseList(abortController.signal)
    return { films: selectUseCaseFilms(all, SPEC.featuredSlugs) }
  },
  head: ({ loaderData }) => buildUseCaseHead(SPEC, loaderData?.films ?? []),
  component: TalkingHeadUseCaseRoute,
})

function TalkingHeadUseCaseRoute() {
  const { films } = Route.useLoaderData()
  return <UseCasePage spec={SPEC} films={films} />
}
