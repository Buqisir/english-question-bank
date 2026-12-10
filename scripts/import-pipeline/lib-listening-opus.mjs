// 听力省流量音轨（F2）：从规范化后的 playback.mp3 转一条 Opus 单声道 WebM。
// 新卷和旧卷补转走同一条路（都从 playback.mp3 转），时间轴和 MP3 一致：WebM 头里带 Opus 预跳过，
// 2026-12-10 在 Chromium 实测跳到任意位置误差 ≤1.3 ms（MP3 自己平均晚 26 ms）。
// 只在导题机器上跑，不在生产主机转码。
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync, renameSync, rmSync } from 'node:fs'
import path from 'node:path'
import {
  LISTENING_RENDITIONS,
  RENDITION_DURATION_TOLERANCE_SECONDS,
  readWebmOpusHeader,
  renditionMaxBytes,
} from '../../shared/listening-renditions/format.mjs'

export const PLAYBACK_RELATIVE = 'materialization/listening-audio/playback.mp3'

// 放在 fast-import 的工作目录（不在卷子目录里）：音轨不进送审包、不进封存清单。
export function renditionPath(workDir, renditionId = 'opus24') {
  return path.join(workDir, LISTENING_RENDITIONS[renditionId].fileName)
}

function probeDuration(file) {
  const probe = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { encoding: 'utf8' })
  const seconds = Number(String(probe.stdout).trim())
  if (probe.status !== 0 || !Number.isFinite(seconds) || seconds <= 0) throw new Error(`ffprobe 读不出时长：${file}`)
  return seconds
}

/**
 * 转码并自检（和服务器同一套校验：WebM + 单条 Opus 单声道、时长差 ≤0.1 s、大小上限）。
 * @returns {{ file: string, byteLength: number, durationSeconds: number, playbackDurationSeconds: number }}
 */
export function encodeListeningOpus(playbackFile, outFile, renditionId = 'opus24') {
  const rendition = LISTENING_RENDITIONS[renditionId]
  if (!rendition) throw new Error(`不认识的音轨档 ${renditionId}`)
  const playbackDurationSeconds = probeDuration(playbackFile)
  const temporary = `${outFile}.tmp-${process.pid}.webm`
  try {
    execFileSync('ffmpeg', [
      '-nostdin', '-v', 'error', '-y',
      '-i', playbackFile,
      '-map', '0:a:0', '-vn',
      '-ac', '1',
      '-c:a', 'libopus', '-b:a', String(rendition.bitrate), '-vbr', 'on', '-application', 'audio',
      '-fflags', '+bitexact', '-flags:a', '+bitexact',
      '-f', 'webm', temporary,
    ], { stdio: 'pipe' })
    const bytes = new Uint8Array(readFileSync(temporary))
    const header = readWebmOpusHeader(bytes)
    if (header.channels !== 1) throw new Error(`Opus 音轨应为单声道，实际 ${header.channels}`)
    const drift = Math.abs(header.durationSeconds - playbackDurationSeconds)
    if (drift > RENDITION_DURATION_TOLERANCE_SECONDS) throw new Error(`Opus 时长和 MP3 差 ${drift.toFixed(3)} s`)
    const max = renditionMaxBytes(rendition, playbackDurationSeconds)
    if (bytes.length > max) throw new Error(`Opus 音轨 ${bytes.length} 字节超过上限 ${max}`)
    renameSync(temporary, outFile)
    return { file: outFile, byteLength: bytes.length, durationSeconds: header.durationSeconds, playbackDurationSeconds }
  } catch (error) {
    rmSync(temporary, { force: true })
    throw error
  }
}
