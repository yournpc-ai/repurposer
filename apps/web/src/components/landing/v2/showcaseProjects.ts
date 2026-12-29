import { DEMO_BASE, type Locale, type ShowcaseFilm } from "./copy"

interface Direction {
  name: string
  genre: string
  title: string
  inspect: string
  adjust: string
  brief: string
  observation: string
  pitch: string
  reply: string
  response: string
  opening: string
  closeUp: string
  middle: string
  ending: string
}

interface Project {
  slug: string
  aspect: ShowcaseFilm["aspect"]
  videoUrl: string
  posterUrl: string
  duration: number
  still: number
  beats: [number, number]
  crop: { scale: number; origin: string; until: number }
  copy: Record<Locale, Direction>
}

// Shot cues, framing crops, and media URLs stay coupled to each authored showcase project
// so rotating the curated FilmsMarquee gallery never hides the StudioShowcaseV2 section.
export const projects: Project[] = [
  {
    slug: "product-promo-stripe-demo",
    aspect: "16:9",
    videoUrl: `${DEMO_BASE}/product-promo-stripe-demo-65b14620.mp4`,
    posterUrl: `${DEMO_BASE}/product-promo-stripe-demo-poster-a9296064.webp`,
    duration: 30,
    still: 1.3,
    beats: [6, 15],
    crop: { scale: 2.35, origin: "100% 16%", until: 2.2 },
    copy: {
      en: {
        name: "Stripe",
        genre: "Brand film",
        title: "After the tap",
        inspect: "Reviewing the checkout recording",
        adjust: "Framing the $49 payment",
        brief: "Can you make a 30-second film for Stripe?",
        observation: "Everyone sees the Pay button. Almost nobody sees what happens next.",
        pitch: "I’d open on a $49 checkout, then pull back to a year of payments. One small sale makes that scale feel real.",
        reply: "Can we start closer on that $49?",
        response: "Let’s give that $49 two seconds of its own. Then we’ll pull back to reveal the checkout.",
        opening: "A customer taps Pay on a $49 order.",
        closeUp: "Hold on $49, then reveal the checkout.",
        middle: "The currency changes. The gesture stays the same.",
        ending: "Pull back from one sale to a year of payments.",
      },
      zh: {
        name: "Stripe",
        genre: "品牌短片",
        title: "按下付款之后",
        inspect: "查看结账录屏",
        adjust: "给 49 美元的订单做特写",
        brief: "帮 Stripe 做一支 30 秒的品牌短片。",
        observation: "每个人都见过付款键，鲜有人看到按下它之后发生的事。",
        pitch: "我想从一笔 49 美元的订单，拉远到 Stripe 一整年的交易。这样，观众看到最后那个大数字时，还记得最初下单的那个人。",
        reply: "能不能先给那 49 美元一个特写？",
        response: "先让这笔生意独占两秒画面，再拉远，露出完整的结账页。",
        opening: "一笔 49 美元的订单，顾客点下付款。",
        closeUp: "在 49 美元上停两秒，再露出整个结账页。",
        middle: "货币接连切换，付款的动作始终没变。",
        ending: "从这一笔生意，拉远到一整年的交易。",
      },
    },
  },
  {
    slug: "ads-creator-fortitude-talking-head",
    aspect: "9:16",
    videoUrl: `${DEMO_BASE}/ads-creator-fortitude-talking-head-8a7ef2e2.mp4`,
    posterUrl: `${DEMO_BASE}/ads-creator-fortitude-talking-head-poster-688cd343.webp`,
    duration: 41,
    still: 1,
    beats: [6, 20],
    crop: { scale: 1.22, origin: "50% 36%", until: 2 },
    copy: {
      en: {
        name: "Fortitude",
        genre: "Portrait",
        title: "Hold their gaze",
        inspect: "Reviewing the interview",
        adjust: "Reframing the speaker’s eyes",
        brief: "Can this feel like a conversation with one person?",
        observation: "The strongest moment is when the speaker looks right at us.",
        pitch: "I’d keep that eye contact through the first line. Then I’d frame the speaker in a circle so the words have room to land above it.",
        reply: "Let’s open on a closer shot.",
        response: "I’ll open tight on the eyes and ease back before the first graphic.",
        opening: "Let the speaker fill the frame.",
        closeUp: "Open close on the eyes, then ease back.",
        middle: "Frame the speaker in a circle below the type.",
        ending: "Come back in close as the words build.",
      },
      zh: {
        name: "内心的力量",
        genre: "人物口播",
        title: "看着我说",
        inspect: "查看访谈素材",
        adjust: "把镜头推近到讲述者的双眼",
        brief: "我想把这段口播剪得像一场一对一的谈话。",
        observation: "最打动我的是讲述者直视镜头的那一刻。",
        pitch: "我会让这个眼神陪观众听完第一句话，再用一个圆框留住人物，把上方的空间让给文字。",
        reply: "开头能再靠近一点吗？",
        response: "先让观众看清眼神，第一组文字出现前再拉回原来的景别。",
        opening: "人物直视镜头，说完第一句话。",
        closeUp: "从脸部特写开始，再慢慢拉远。",
        middle: "人物收进圆框，文字在上方出现。",
        ending: "画面切回近景，文字逐个出现。",
      },
    },
  },
  {
    slug: "visual-craft-3d-type-sculpture",
    aspect: "16:9",
    videoUrl: `${DEMO_BASE}/visual-craft-3d-type-sculpture-5f00a224.mp4`,
    posterUrl: `${DEMO_BASE}/visual-craft-3d-type-sculpture-poster-5d515b94.webp`,
    duration: 16,
    still: 1.5,
    beats: [5.2, 11],
    crop: { scale: 1.7, origin: "50% 50%", until: 2.4 },
    copy: {
      en: {
        name: "Form",
        genre: "Typography",
        title: "Through the letter",
        inspect: "Reading the supplied copy",
        adjust: "Tracing the curves of the letters",
        brief: "Can you make a film using just these words?",
        observation: "Look at the space inside a letter. It’s already a doorway.",
        pitch: "I’d wrap the words around a column, then take us through one of the letters. On the other side, the whole room is made of type.",
        reply: "Let’s see the letterforms up close first.",
        response: "We’ll see just the curves at first. As the camera pulls back, they turn into words.",
        opening: "Lines of type wrap around a spinning column.",
        closeUp: "Start on the curves, then reveal the column.",
        middle: "Fly through a letter into a tunnel of words.",
        ending: "Stop on a single frame of type.",
      },
      zh: {
        name: "流动的字",
        genre: "动态字体",
        title: "穿过一个字母",
        inspect: "阅读文案",
        adjust: "沿着字母的曲线调整取景",
        brief: "只用这几行字，能拍一支片子吗？",
        observation: "看字母中间那块留白，像不像一扇门？",
        pitch: "我想先让文字绕成一根旋转的圆柱，再带镜头穿过其中一个字母。等我们到了门的另一边，整间屋子都是字。",
        reply: "开头先凑近看看字的笔画。",
        response: "第一眼只看到弧线，等镜头退开，观众才发现那是字。",
        opening: "一行行字绕着圆柱旋转。",
        closeUp: "先看清笔画的弧度，再露出整个字柱。",
        middle: "穿过字母，四周变成文字隧道。",
        ending: "突然停下，定格成一张字体海报。",
      },
    },
  },
  {
    slug: "vlog-discover-uk-montage",
    aspect: "16:9",
    videoUrl: `${DEMO_BASE}/vlog-discover-uk-montage-a03fdd9f.mp4`,
    posterUrl: `${DEMO_BASE}/vlog-discover-uk-montage-poster-2b24c640.webp`,
    duration: 18.5,
    still: 0.7,
    beats: [4.5, 13],
    crop: { scale: 1.45, origin: "50% 50%", until: 1.3 },
    copy: {
      en: {
        name: "Britain",
        genre: "Travel diary",
        title: "Britain in a beat",
        inspect: "Reviewing the travel photos",
        adjust: "Reframing the first photo",
        brief: "Turn my UK travel photos into a short film.",
        observation: "The photos are still, but the trip felt fast.",
        pitch: "I’d carry one forward motion from place to place, cutting on the beat. For the last photo, let everything come to a stop.",
        reply: "Start with a detail before we see the view.",
        response: "I’ll open on the center of the first photo and pull out just in time for the next beat.",
        opening: "Push into the first photograph.",
        closeUp: "A single detail opens into a wide view.",
        middle: "Match the landmarks to the beat.",
        ending: "Hold on the last image like a postcard.",
      },
      zh: {
        name: "英国之旅",
        genre: "旅行日记",
        title: "一路向前",
        inspect: "浏览旅行照片",
        adjust: "调整第一张照片的取景",
        brief: "把我的英国旅行照片剪成一支短片。",
        observation: "照片是静止的，旅行的记忆却一直在往前跑。",
        pitch: "我会沿着同一个方向穿过不同的城市，每一拍换一个地方。等到最后一张照片，让一切慢下来。",
        reply: "先从第一张照片里的细节开始吧。",
        response: "先给照片中心一个特写，赶在下一拍之前露出全景。",
        opening: "镜头推入第一张照片。",
        closeUp: "从照片的局部拉开，露出整片风景。",
        middle: "随着鼓点，在地标之间切换。",
        ending: "在最后一张照片上停留，像一张明信片。",
      },
    },
  },
]
