import { useRef, useState, type ReactNode, type Ref } from "react"
import { Camera, ImageUp, LoaderCircle, Trash2 } from "lucide-react"
import { DropdownMenu, Tooltip } from "radix-ui"
import { SettingRow } from "./setting-row"

// The company's logo or a person's photo, as one row of the settings. The picture itself is the button. It is saved at once.
// The picture is opened here and saved as a fresh, small copy, so nothing else that was in the file is kept.
export async function readPicture(file: File, photo: boolean, limit: number): Promise<Blob> {
  if (file.size > 20 * 1024 * 1024) throw new Error("Choose a picture of up to 20 MB.")
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = url
    await image.decode().catch(() => { throw new Error("This file couldn’t be opened as a picture. Try a PNG or JPEG file.") })
    const { naturalWidth: width, naturalHeight: height } = image
    // A photo is cut to a square around its middle. A logo is never cut.
    const wide = photo ? Math.min(width, height) : width, high = photo ? wide : height
    for (const most of [512, 384, 256, 160]) {
      const scale = Math.min(1, most / Math.max(wide, high)), canvas = document.createElement("canvas")
      canvas.width = Math.max(1, Math.round(wide * scale)); canvas.height = Math.max(1, Math.round(high * scale))
      const ink = canvas.getContext("2d")!
      // A JPEG has nothing see-through: without this it would turn black.
      if (photo) { ink.fillStyle = "#fff"; ink.fillRect(0, 0, canvas.width, canvas.height) }
      ink.drawImage(image, (width - wide) / 2, (height - high) / 2, wide, high, 0, 0, canvas.width, canvas.height)
      const copy = await new Promise<Blob | null>(done => canvas.toBlob(done, photo ? "image/jpeg" : "image/png", .9))
      if (copy && copy.size <= limit) return copy
    }
    throw new Error("This picture has too much detail. Choose a simpler one.")
  } finally { URL.revokeObjectURL(url) }
}

/** The picture is the button: without one a press opens the file chooser, with one a small menu to choose another or remove it.
 *  A camera appears over it under the pointer and the keyboard; on touch screens a small badge is always there. */
export function PictureButton({ ref, name, picture, empty, photo = false, busy = false, describedBy, align = "end", onPick, onRemove }: {
  ref?: Ref<HTMLButtonElement>; /** "picture" or "logo". */ name: string; picture?: string | null; empty: ReactNode; photo?: boolean; busy?: boolean; describedBy?: string; align?: "start" | "end"
  onPick: (file: File) => void; onRemove: () => void
}) {
  const input = useRef<HTMLInputElement>(null), [open, setOpen] = useState(false)
  const words = picture ? `Change ${name}` : `Add ${name}`
  const choose = () => { if (!busy) input.current?.click() }
  const face = (
    <button ref={ref} type="button" data-picture-button="" aria-label={words} aria-disabled={busy || undefined} aria-busy={busy || undefined} aria-describedby={describedBy}
      aria-haspopup={picture ? "menu" : undefined} aria-expanded={picture ? open : undefined}
      // The menu takes Enter and Space for itself, so the keyboard opens the file chooser here.
      onKeyDown={event => { if (!picture && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); choose() } }}
      onClick={() => { if (!picture) choose() }}>
      <span data-picture={photo ? "photo" : "logo"}>{picture ? <img src={picture} alt="" /> : empty}</span>
      <span data-picture-layer={photo ? "photo" : "logo"} aria-hidden="true">{busy ? <LoaderCircle data-picture-spinner="" /> : <Camera />}</span>
      <span data-picture-badge="" aria-hidden="true"><Camera /></span>
    </button>
  )
  return (
    <Tooltip.Provider delayDuration={150} disableHoverableContent>
      <input ref={input} type="file" accept="image/*" hidden onChange={event => { const file = event.target.files?.[0]; event.target.value = ""; if (file) onPick(file) }} />
      <DropdownMenu.Root modal={false} open={open && !!picture && !busy} onOpenChange={next => setOpen(next && !!picture && !busy)}>
        <Tooltip.Root>
          <Tooltip.Trigger asChild><DropdownMenu.Trigger asChild>{face}</DropdownMenu.Trigger></Tooltip.Trigger>
          {!open && <Tooltip.Portal><Tooltip.Content data-side-hint="" side="top" sideOffset={8}>{words}</Tooltip.Content></Tooltip.Portal>}
        </Tooltip.Root>
        <DropdownMenu.Portal>
          <DropdownMenu.Content data-side-menu="" data-motion="popup" align={align} sideOffset={8} collisionPadding={8} aria-label={words} style={{ width: 192 }}>
            <DropdownMenu.Item onSelect={choose}><ImageUp aria-hidden="true" /><span>Choose another</span></DropdownMenu.Item>
            <DropdownMenu.Item onSelect={onRemove}><Trash2 aria-hidden="true" /><span>Remove {name}</span></DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </Tooltip.Provider>
  )
}

/** `picture` is the address of the saved one. `empty` stands in its place until there is one: the first letter of the company, or the person's avatar. `onSave` gets null to remove it and throws an Error with the words to show. */
export function PictureSetting({ id, label, help, picture, empty, photo = false, limit = 128 * 1024, onSave }: {
  id: string; label: string; help: string; picture?: string | null; empty: ReactNode; photo?: boolean; limit?: number
  onSave: (picture: Blob | null) => Promise<void>
}) {
  const button = useRef<HTMLButtonElement>(null), running = useRef(false)
  const [busy, setBusy] = useState(false), [problem, setProblem] = useState(""), [status, setStatus] = useState("")
  async function save(file: File | null) {
    if (running.current) return
    running.current = true
    setBusy(true); setProblem(""); setStatus("")
    try {
      await onSave(file && await readPicture(file, photo, limit))
      setStatus(file ? `${label} saved.` : `${label} removed.`)
    } catch (error) { setProblem((error as Error).message) }
    running.current = false
    setBusy(false)
    button.current?.focus()
  }
  return (
    <SettingRow id={id} label={label} help={help} error={problem} status={status}>
      <div data-picture-setting="">
        <PictureButton ref={button} name={label.toLowerCase()} picture={picture} empty={empty} photo={photo} busy={busy} describedBy={`${id}-help`} onPick={file => void save(file)} onRemove={() => void save(null)} />
      </div>
    </SettingRow>
  )
}
