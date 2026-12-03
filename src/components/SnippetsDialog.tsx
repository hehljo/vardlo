import { useEffect, useState } from "react"
import { api, type Snippet } from "@/lib/api"
import { useI18n } from "@/i18n/core"
import { copyToClipboard } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Check, Code2, Copy, Loader2, Pencil, Plus, Trash2 } from "lucide-react"

export function SnippetsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const { t } = useI18n()
  const [items, setItems] = useState<Snippet[]>([])
  const [loading, setLoading] = useState(true)
  const [query, setQuery] = useState("")
  const [creating, setCreating] = useState(false)
  const [newTitle, setNewTitle] = useState("")
  const [newCode, setNewCode] = useState("")
  const [editId, setEditId] = useState<string | null>(null)
  const [editTitle, setEditTitle] = useState("")
  const [editCode, setEditCode] = useState("")
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [copiedId, setCopiedId] = useState("")
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState("")

  useEffect(() => {
    if (!open) return
    let active = true
    api.snippets()
      .then((res) => {
        if (!active) return
        setItems(res.snippets || [])
        setErr("")
      })
      .catch((e) => {
        if (active) setErr(e instanceof Error ? e.message : t("snippets.loadError"))
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [open, t])

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault()
    setErr("")
    setBusy(true)
    try {
      const res = await api.createSnippet({ title: newTitle.trim(), code: newCode })
      setItems((prev) => [res.snippet, ...prev])
      setNewTitle("")
      setNewCode("")
      setCreating(false)
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : t("common.saveFailed"))
    } finally {
      setBusy(false)
    }
  }

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!editId) return
    setErr("")
    setBusy(true)
    try {
      const res = await api.updateSnippet(editId, { title: editTitle.trim(), code: editCode })
      setItems((prev) => prev.map((it) => (it.id === editId ? res.snippet : it)))
      setEditId(null)
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : t("snippets.updateFailed"))
    } finally {
      setBusy(false)
    }
  }

  const handleDelete = async (id: string) => {
    setErr("")
    setBusy(true)
    try {
      await api.deleteSnippet(id)
      setItems((prev) => prev.filter((it) => it.id !== id))
      setConfirmDeleteId(null)
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : t("snippets.deleteFailed"))
    } finally {
      setBusy(false)
    }
  }

  const q = query.trim().toLowerCase()
  const filtered = q
    ? items.filter((it) => it.title.toLowerCase().includes(q) || it.code.toLowerCase().includes(q))
    : items

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85dvh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Code2 className="h-4 w-4" /> {t("snippets.title")}
          </DialogTitle>
          <DialogDescription>
            {t("snippets.description")}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            {items.length >= 2 && (
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t("snippets.filterPlaceholder")}
                className="min-w-0 flex-1"
              />
            )}
            <Button
              type="button"
              size="sm"
              variant={creating ? "secondary" : "default"}
              className="ml-auto"
              onClick={() => {
                setCreating((c) => !c)
                setErr("")
              }}
            >
              <Plus className="h-4 w-4" /> {t("snippets.newButton")}
            </Button>
          </div>

          {err && <p className="text-xs text-error">{err}</p>}

          {creating && (
            <form onSubmit={handleCreate} className="space-y-2 rounded-lg border p-3">
              <Input
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder={t("snippets.newTitlePlaceholder")}
                required
                autoFocus
              />
              <textarea
                value={newCode}
                onChange={(e) => setNewCode(e.target.value)}
                placeholder={t("snippets.newCodePlaceholder")}
                rows={4}
                required
                className="w-full rounded-md border bg-background px-3 py-2 font-mono text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
              <div className="flex justify-end gap-2">
                <Button type="button" size="sm" variant="outline" onClick={() => setCreating(false)}>
                  {t("common.cancel")}
                </Button>
                <Button type="submit" size="sm" disabled={busy}>
                  {busy && <Loader2 className="animate-spin" />} {t("common.save")}
                </Button>
              </div>
            </form>
          )}

          {loading ? (
            <Loader2 className="mx-auto my-6 h-5 w-5 animate-spin text-muted-foreground" />
          ) : filtered.length === 0 ? (
            <p className="rounded-lg border border-dashed py-6 text-center text-sm text-muted-foreground">
              {items.length === 0 ? t("snippets.empty") : t("snippets.noMatches")}
            </p>
          ) : (
            <div className="space-y-2.5">
              {filtered.map((it) => {
                const isEditing = editId === it.id
                const isConfirmDelete = confirmDeleteId === it.id
                return (
                  <div key={it.id} className="space-y-2 rounded-lg border p-3">
                    {isEditing ? (
                      <form onSubmit={handleSaveEdit} className="space-y-2">
                        <Input
                          value={editTitle}
                          onChange={(e) => setEditTitle(e.target.value)}
                          placeholder={t("snippets.editTitlePlaceholder")}
                          required
                        />
                        <textarea
                          value={editCode}
                          onChange={(e) => setEditCode(e.target.value)}
                          rows={4}
                          required
                          className="w-full rounded-md border bg-background px-3 py-2 font-mono text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        />
                        <div className="flex justify-end gap-2">
                          <Button type="button" size="sm" variant="outline" onClick={() => setEditId(null)}>
                            {t("common.cancel")}
                          </Button>
                          <Button type="submit" size="sm" disabled={busy}>
                            {busy && <Loader2 className="animate-spin" />} {t("common.save")}
                          </Button>
                        </div>
                      </form>
                    ) : (
                      <>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="min-w-0 flex-1 break-words text-sm font-medium leading-snug">{it.title}</span>
                          <div className="flex flex-wrap items-center gap-1">
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              aria-label={t("snippets.copyAria", { title: it.title })}
                              onClick={async () => {
                                if (await copyToClipboard(it.code)) {
                                  setCopiedId(it.id)
                                  setTimeout(() => setCopiedId((cur) => (cur === it.id ? "" : cur)), 2000)
                                }
                              }}
                            >
                              {copiedId === it.id ? (
                                <><Check className="h-3.5 w-3.5 text-success" /> {t("common.copied")}</>
                              ) : (
                                <><Copy className="h-3.5 w-3.5" /> {t("common.copy")}</>
                              )}
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              aria-label={t("snippets.editAria", { title: it.title })}
                              onClick={() => {
                                setEditId(it.id)
                                setEditTitle(it.title)
                                setEditCode(it.code)
                                setConfirmDeleteId(null)
                              }}
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </Button>
                            {isConfirmDelete ? (
                              <>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="destructive"
                                  disabled={busy}
                                  aria-label={t("snippets.confirmDeleteAria", { title: it.title })}
                                  onClick={() => void handleDelete(it.id)}
                                >
                                  {t("snippets.confirmDeleteBtn")}
                                </Button>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => setConfirmDeleteId(null)}
                                >
                                  {t("common.no")}
                                </Button>
                              </>
                            ) : (
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                aria-label={t("snippets.deleteAria", { title: it.title })}
                                onClick={() => setConfirmDeleteId(it.id)}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            )}
                          </div>
                        </div>
                        <pre className="max-h-36 overflow-auto rounded-md bg-secondary/45 p-2.5 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words">
                          {it.code}
                        </pre>
                      </>
                    )}
                  </div>
                )
              })}
            </div>
          )}

          <div className="flex justify-end">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t("common.close")}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
