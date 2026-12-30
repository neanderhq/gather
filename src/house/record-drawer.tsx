"use client"

import { useRef, useState, type ReactNode } from "react"
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"

// The one drawer for records and long forms. The dimmed page, Escape and the close button all take the same way out:
// it closes, asks first when text would be lost, and stays and says so while a save runs.
// A form in one column is narrow; pass `wide` for an open record or a form in steps.
// Never stop a press on the dimmed page with onInteractOutside: a press that does nothing looks broken.
export function RecordDrawer({ open, close, title, wide = false, unsaved = false, saving = false, children, footer }: {
  open: boolean; close: () => void; title: string; wide?: boolean; unsaved?: boolean; saving?: boolean; children: ReactNode; footer?: ReactNode
}) {
  const [asking, setAsking] = useState(false)
  const [tried, setTried] = useState(false)
  if (!saving && tried) setTried(false)
  const body = useRef<HTMLDivElement>(null)
  const leave = () => {
    if (saving) return setTried(true)
    if (unsaved) return setAsking(true)
    close()
  }
  return (
    <Dialog open={open} onOpenChange={next => { if (!next) leave() }}>
      <DialogContent data-drawer={wide ? "record" : "form"} data-motion="drawer" aria-describedby={undefined}>
        <div data-drawer-head=""><DialogTitle>{title}</DialogTitle></div>
        <div data-drawer-body="" ref={body} tabIndex={-1}>{children}</div>
        {(footer || saving) && (
          <div data-drawer-foot="">
            <p data-drawer-wait="" role="status">{saving && tried ? "Still saving. You can close this in a moment." : ""}</p>
            {footer}
          </div>
        )}
        <AlertDialog open={asking} onOpenChange={setAsking}>
          <AlertDialogContent data-motion="dialog" onCloseAutoFocus={event => { event.preventDefault(); body.current?.focus() }}>
            <AlertDialogHeader>
              <AlertDialogTitle>Discard what you typed?</AlertDialogTitle>
              <AlertDialogDescription>It has not been saved.</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel autoFocus>Keep editing</AlertDialogCancel>
              <AlertDialogAction onClick={close}>Discard</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DialogContent>
    </Dialog>
  )
}
