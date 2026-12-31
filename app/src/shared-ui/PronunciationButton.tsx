import { VolumeFeedbackIcon, type AudioIconState } from '../icons/MotionIcons'
import { iconMotionInput } from '../icons/motionInput'
import { Button } from './Button.tsx'

export function PronunciationButton({ label, ipa, playback }: {
  label: string
  ipa: string | null
  /** prepare：指上来或刚按下、还没松手时先去取录音，点下去就能响。 */
  playback?: { play: () => void; prepare?: () => void; state: AudioIconState; label: string }
}) {
  const text = <>{label}{label && ipa ? ' ' : null}{ipa && <span lang="en-fonipa">{ipa}</span>}</>
  if (!playback) return ipa ? <span>{text}</span> : null
  return (
    <Button
      {...iconMotionInput}
      tone="subtle"
      aria-label={playback.label}
      icon={<VolumeFeedbackIcon size={14} state={playback.state} />}
      onPointerEnter={playback.prepare}
      onFocus={playback.prepare}
      onClick={playback.play}
    >
      {text}
    </Button>
  )
}
