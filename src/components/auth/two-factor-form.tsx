"use client"

import * as React from "react"
import { Loader2 } from "lucide-react"
import { useTranslations } from "next-intl"
import { useRouter } from "@/i18n/navigation"
import { Banner } from "@/components/bento"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { authClient } from "@/lib/auth/client"

export function TwoFactorForm() {
  const t = useTranslations("auth.twoFactor")
  const router = useRouter()
  const [pending, setPending] = React.useState(false)
  const [trustDevice, setTrustDevice] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    setPending(true)
    setError(null)
    const { error } = await authClient.twoFactor.verifyTotp({
      code: String(form.get("code")),
      trustDevice,
    })
    setPending(false)
    if (error) {
      setError(t("error"))
      return
    }
    router.push("/")
    router.refresh()
  }

  return (
    <Card>
      <CardHeader>
        <h1 className="bp-title-lg">{t("title")}</h1>
        <CardDescription>{t("description")}</CardDescription>
      </CardHeader>
      <CardContent>
        {error && <Banner tone="danger" title={error} className="mb-4" />}
        <form onSubmit={onSubmit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="code">{t("code")}</Label>
            <Input
              id="code"
              name="code"
              inputMode="numeric"
              pattern="[0-9]{6}"
              maxLength={6}
              autoComplete="one-time-code"
              required
            />
          </div>
          <div className="flex items-center gap-2">
            <Switch id="trust" checked={trustDevice} onCheckedChange={setTrustDevice} />
            <Label htmlFor="trust">{t("trustDevice")}</Label>
          </div>
          <Button type="submit" className="w-full" disabled={pending}>
            {pending && <Loader2 className="size-4 animate-spin" />}
            {t("submit")}
          </Button>
        </form>
      </CardContent>
    </Card>
  )
}
