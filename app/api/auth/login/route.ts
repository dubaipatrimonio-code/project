import { type NextRequest, NextResponse } from "next/server"
import { AuthSecurity } from "@/lib/security/auth"
import { CaptchaSecurity } from "@/lib/security/captcha"
import { SecurityLogger } from "@/lib/security/logger"

export async function POST(request: NextRequest) {
  try {
    const ip = request.ip || request.headers.get("x-forwarded-for") || "unknown"
    const userAgent = request.headers.get("user-agent") || "unknown"
    const { email, password, captchaAnswer, captchaToken } = await request.json()

    // Validar entrada
    if (!email || !password) {
      return NextResponse.json({ error: "Email e senha são obrigatórios" }, { status: 400 })
    }

    const identifier = `${ip}-${email}`

    // Verificar cooldown
    if (CaptchaSecurity.isInCooldown(identifier)) {
      const cooldownTime = CaptchaSecurity.getCooldownTime(identifier)
      SecurityLogger.log("WARNING", "LOGIN_DURING_COOLDOWN", { email }, ip, userAgent)

      return NextResponse.json(
        {
          error: "Muitas tentativas. Tente novamente em alguns minutos.",
          cooldownTime: Math.ceil(cooldownTime / 1000),
        },
        { status: 429 },
      )
    }

    // Verificar captcha se necessário
    if (CaptchaSecurity.requiresCaptcha(identifier)) {
      if (!captchaAnswer || !captchaToken) {
        const captcha = CaptchaSecurity.generateSimpleCaptcha()
        return NextResponse.json({
          requiresCaptcha: true,
          captcha: captcha.question,
          captchaToken: Buffer.from(captcha.answer).toString("base64"),
        })
      }

      const expectedAnswer = Buffer.from(captchaToken, "base64").toString()
      if (captchaAnswer !== expectedAnswer) {
        CaptchaSecurity.recordAttempt(identifier, false)
        SecurityLogger.log("WARNING", "CAPTCHA_FAILED", { email }, ip, userAgent)

        return NextResponse.json({ error: "Captcha incorreto" }, { status: 400 })
      }
    }

    // Tentar autenticar
    const authResult = await AuthSecurity.authenticateUser(email, password, ip, userAgent)

    if (!authResult.success) {
      CaptchaSecurity.recordAttempt(identifier, false)
      SecurityLogger.log("WARNING", "LOGIN_FAILED", { email, reason: authResult.message }, ip, userAgent)

      return NextResponse.json({ error: authResult.message }, { status: 401 })
    }

    // Login bem-sucedido
    CaptchaSecurity.recordAttempt(identifier, true)
    SecurityLogger.log("INFO", "LOGIN_SUCCESS", { email, userId: authResult.user?.id }, ip, userAgent)

    if (authResult.requiresTwoFactor) {
      return NextResponse.json({
        requiresTwoFactor: true,
        message: authResult.message,
      })
    }

    return NextResponse.json({
      success: true,
      message: authResult.message,
      user: {
        id: authResult.user?.id,
        email: authResult.user?.email,
      },
    })
  } catch (error) {
    SecurityLogger.log(
      "CRITICAL",
      "LOGIN_ERROR",
      { error: error.message },
      request.ip || "unknown",
      request.headers.get("user-agent") || "unknown",
    )

    return NextResponse.json({ error: "Erro interno do servidor" }, { status: 500 })
  }
}
