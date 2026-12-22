import { bilibiliDriver } from "./bilibili.js"
import { channelsDriver } from "./channels.js"
import { douyinDriver } from "./douyin.js"
import { instagramDriver } from "./instagram.js"
import { tiktokDriver } from "./tiktok.js"
import { xDriver } from "./x.js"
import { xiaohongshuDriver } from "./xiaohongshu.js"
import { youtubeDriver } from "./youtube.js"

export const DRIVERS = [
  youtubeDriver,
  xDriver,
  tiktokDriver,
  instagramDriver,
  xiaohongshuDriver,
  douyinDriver,
  bilibiliDriver,
  channelsDriver,
]

const DRIVER_BY_ID = new Map()
const ALIAS_MAP = {
  yt: "youtube",
  twitter: "x",
  tt: "tiktok",
  ig: "instagram",
  xhs: "xiaohongshu",
  dy: "douyin",
  bili: "bilibili",
  wx: "channels",
}

for (const driver of DRIVERS) {
  DRIVER_BY_ID.set(driver.id, driver)
  DRIVER_BY_ID.set(driver.shortKey, driver)
}

export function getDriver(platform) {
  if (!platform) return null
  const key = String(platform).trim().toLowerCase()
  return DRIVER_BY_ID.get(key) || DRIVER_BY_ID.get(ALIAS_MAP[key]) || null
}

export function encodePlatformStatusParam(statusMap) {
  return DRIVERS.map((d) => `${d.id}:${statusMap[d.id] ? "1" : "0"}`).join(",")
}
