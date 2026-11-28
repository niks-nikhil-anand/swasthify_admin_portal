"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { AlertCircle, Eye, EyeOff, Loader2, Smartphone, Mail, KeyRound } from "lucide-react"
import { toast } from "sonner"
import { RecaptchaVerifier, signInWithPhoneNumber, type ConfirmationResult } from "firebase/auth"

import { identityAuth } from "@/lib/firebase"
import { fetchWithTimeout, formatRetryDuration, getAuthErrorMessage, parseRetryAfter, readAuthApiErrorBody } from "@/lib/auth-error-utils.mjs"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"

interface UserAuthFormProps extends React.HTMLAttributes<HTMLDivElement> {
    redirectTo?: string
    role?: string
    onPasswordlessToggle?: () => void
}

export function LoginForm({ className, redirectTo = "/doctor-panel", role = "doctor", onPasswordlessToggle, ...props }: UserAuthFormProps) {
    const router = useRouter()
    const [isLoading, setIsLoading] = React.useState<boolean>(false)
    const [loginMethod, setLoginMethod] = React.useState<"email" | "mobile">("email")
    const [showPassword, setShowPassword] = React.useState(false)
    const [formError, setFormError] = React.useState<string | null>(null)
    const [fieldErrors, setFieldErrors] = React.useState<{ email?: string; password?: string; otp?: string }>({})
    const [rateLimitRemaining, setRateLimitRemaining] = React.useState(0)
    const submitLockRef = React.useRef(false)
    const rateLimitWasActiveRef = React.useRef(false)
    const recaptchaVerifierRef = React.useRef<RecaptchaVerifier | null>(null);

    const getDashboardRedirect = (userRole: string) => {
        const normalizedRole = userRole.toUpperCase();
        if (normalizedRole === "SUPER_ADMIN" || normalizedRole === "ADMIN") return "/superAdmin/dashboard";
        if (normalizedRole === "DOCTOR") return "/doctor-panel/dashboard";
        if (normalizedRole === "LAB") return "/lab-panel/dashboard";
        return "/me";
    }

    // Form states
    const [email, setEmail] = React.useState("")
    const [password, setPassword] = React.useState("")
    const [mobile, setMobile] = React.useState("")
    const [otp, setOtp] = React.useState("")
    const [isOtpSent, setIsOtpSent] = React.useState(false)
    const [confirmationResult, setConfirmationResult] = React.useState<ConfirmationResult | null>(null)

    // Email OTP states
    const [emailMode, setEmailMode] = React.useState<"password" | "otp">("password")
    const [emailOtp, setEmailOtp] = React.useState("")
    const [isEmailOtpSent, setIsEmailOtpSent] = React.useState(false)

    // Timer state
    const [mobileTimeLeft, setMobileTimeLeft] = React.useState(30)
    const [emailTimeLeft, setEmailTimeLeft] = React.useState(30)

    React.useEffect(() => {
        let mobileInterval: NodeJS.Timeout
        let emailInterval: NodeJS.Timeout

        if (isOtpSent && mobileTimeLeft > 0) {
            mobileInterval = setInterval(() => {
                setMobileTimeLeft((prev) => prev - 1)
            }, 1000)
        }

        if (isEmailOtpSent && emailTimeLeft > 0) {
            emailInterval = setInterval(() => {
                setEmailTimeLeft((prev) => prev - 1)
            }, 1000)
        }

        return () => {
            clearInterval(mobileInterval)
            clearInterval(emailInterval)
        }
    }, [isOtpSent, mobileTimeLeft, isEmailOtpSent, emailTimeLeft])

    React.useEffect(() => {
        if (rateLimitRemaining <= 0) {
            if (rateLimitWasActiveRef.current) {
                setFormError((current) => current?.startsWith("Too many failed login attempts") ? "Too many failed login attempts. Please try again." : current)
                rateLimitWasActiveRef.current = false
            }
            return
        }
        const interval = window.setInterval(() => {
            setRateLimitRemaining((remaining) => Math.max(0, remaining - 1));
        }, 1000);
        return () => window.clearInterval(interval);
    }, [rateLimitRemaining])

    // Initialize reCAPTCHA ONCE on mount - clean and simple
    React.useEffect(() => {
        recaptchaVerifierRef.current = new RecaptchaVerifier(identityAuth, "recaptcha-container", {
            size: "invisible",
        });

        return () => {
            recaptchaVerifierRef.current?.clear();
            recaptchaVerifierRef.current = null;
        };
    }, []);

    const clearErrors = () => {
        setFormError((current) => rateLimitRemaining > 0 ? current : null)
        setFieldErrors({})
    }

    const setRateLimitFromResponse = (response: Response) => {
        const seconds = parseRetryAfter(response.headers.get("Retry-After"))
        if (seconds !== null) {
            rateLimitWasActiveRef.current = seconds > 0
            setRateLimitRemaining(seconds)
        }
    }

    async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
        event.preventDefault()
        if (submitLockRef.current || isLoading || rateLimitRemaining > 0) return

        clearErrors()

        const nextFieldErrors: { email?: string; password?: string; otp?: string } = {}
        if (loginMethod === "email") {
            if (!email.trim()) nextFieldErrors.email = "Enter your email address."
            else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) nextFieldErrors.email = "Enter a valid email address."
            if (emailMode === "password" && !password) nextFieldErrors.password = "Enter your password."
            if (emailMode === "otp" && !isEmailOtpSent) {
                if (Object.keys(nextFieldErrors).length) {
                    setFieldErrors(nextFieldErrors)
                    return
                }
                setFormError("Request a sign-in code before continuing.")
                return
            }
            if (emailMode === "otp" && isEmailOtpSent && !/^\d{6}$/.test(emailOtp)) nextFieldErrors.otp = "Enter the 6-digit code."
        } else {
            if (!confirmationResult) {
                setFormError("Request a verification code before continuing.")
                return
            }
            if (!/^\d{6}$/.test(otp)) nextFieldErrors.otp = "Enter the 6-digit code sent to your phone."
        }
        if (Object.keys(nextFieldErrors).length) {
            setFieldErrors(nextFieldErrors)
            return
        }

        submitLockRef.current = true
        setIsLoading(true)

        try {
            if (loginMethod === "email") {
                const body: Record<string, string | undefined> = { email, password, role }

                if (emailMode === "otp") {
                    body.otp = emailOtp
                    delete body.password
                }

                const response = await fetchWithTimeout("/api/auth/login", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(body),
                })

                if (!response.ok) {
                    const apiError = await readAuthApiErrorBody(response)
                    if (response.status === 429 || apiError.code === "RATE_LIMITED") setRateLimitFromResponse(response)
                    setFormError(getAuthErrorMessage(response.status, apiError.code))
                    return
                }

                const data: unknown = await response.json().catch(() => null)
                const user = data && typeof data === "object" && "user" in data ? data.user : null
                if (!user || typeof user !== "object" || !("role" in user) || typeof user.role !== "string") {
                    setFormError("Something went wrong. Please try again later.")
                    return
                }
                toast.success("Login successful")
                const finalRedirect = getDashboardRedirect(user.role)
                router.refresh()
                router.push(finalRedirect)
            } else {
                const result = await confirmationResult!.confirm(otp)
                const idToken = await result.user.getIdToken()
                const response = await fetchWithTimeout("/api/auth/identity-mobile-otp", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ idToken, role }),
                })
                if (!response.ok) {
                    const apiError = await readAuthApiErrorBody(response)
                    if (response.status === 429 || apiError.code === "RATE_LIMITED") setRateLimitFromResponse(response)
                    setFormError(getAuthErrorMessage(response.status, apiError.code))
                    return
                }
                const data: unknown = await response.json().catch(() => null)
                const user = data && typeof data === "object" && "user" in data ? data.user : null
                if (!user || typeof user !== "object" || !("role" in user) || typeof user.role !== "string") {
                    setFormError("Something went wrong. Please try again later.")
                    return
                }
                toast.success("Login successful")
                const finalRedirect = getDashboardRedirect(user.role)
                router.refresh()
                router.push(finalRedirect)
            }
        } catch (error: unknown) {
            if (error instanceof DOMException && error.name === "AbortError") {
                setFormError("Request timed out. Please try again.")
            } else if (error && typeof error === "object" && "code" in error && typeof error.code === "string" && error.code.startsWith("auth/")) {
                setFormError(error.code === "auth/invalid-verification-code"
                    ? "That verification code is incorrect. Please try again."
                    : error.code === "auth/network-request-failed"
                        ? "Unable to connect. Please check your internet connection."
                        : "Unable to verify your code. Please try again.")
            } else {
                setFormError("Unable to connect. Please check your internet connection.")
            }
        } finally {
            submitLockRef.current = false
            setIsLoading(false)
        }
    }

    const handleSendOtp = async () => {
        if (!mobile || mobile.length < 10) return;
        setIsLoading(true);

        try {
            // Reset verifier if it was already used (e.g. user clicked "Change number")
            if (!recaptchaVerifierRef.current) {
                recaptchaVerifierRef.current = new RecaptchaVerifier(identityAuth, "recaptcha-container", {
                    size: "invisible",
                });
            }

            const formattedNumber = `+91${mobile}`;
            const result = await signInWithPhoneNumber(
                identityAuth,
                formattedNumber,
                recaptchaVerifierRef.current
            );
            setConfirmationResult(result);
            setIsOtpSent(true);
            setMobileTimeLeft(30);
            toast.success("OTP sent to your mobile");
        } catch (error: any) {
            const message = error?.code === "auth/network-request-failed"
                ? "Unable to connect. Please check your internet connection."
                : error?.code === "auth/too-many-requests"
                    ? "Too many verification attempts. Please wait before requesting another code."
                    : "Unable to send a verification code. Please try again.";
            toast.error(message);

            // Clear verifier on error so next attempt gets a fresh one
            recaptchaVerifierRef.current?.clear();
            recaptchaVerifierRef.current = null;
        } finally {
            setIsLoading(false);
        }
    };

    const handleSendEmailOtp = async () => {
        if (!email) return
        setIsLoading(true)

        try {
            const response = await fetchWithTimeout("/api/auth/otp", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ email, role }),
            })

            if (!response.ok) {
                const apiError = await readAuthApiErrorBody(response)
                toast.error(getAuthErrorMessage(response.status, apiError.code))
                return
            }

            setIsEmailOtpSent(true)
            setEmailTimeLeft(30) // Reset timer
            toast.success("OTP sent to your email")
        } catch (error) {
            toast.error(error instanceof DOMException && error.name === "AbortError"
                ? "Request timed out. Please try again."
                : "Unable to connect. Please check your internet connection.")
        } finally {
            setIsLoading(false)
        }
    }

    return (
        <div className={cn("grid gap-6", className)} {...props}>
            {/* Method Toggles */}
            <div className="grid grid-cols-2 gap-2 p-1 bg-muted/50 rounded-lg">
                <button
                    type="button"
                    onClick={() => { setLoginMethod("email"); setIsOtpSent(false); clearErrors(); }}
                    className={cn(
                        "flex items-center justify-center gap-2 p-2 text-sm font-medium rounded-md transition-all",
                        loginMethod === "email"
                            ? "bg-background text-foreground shadow-sm ring-1 ring-black/5"
                            : "text-muted-foreground hover:bg-background/50 hover:text-foreground"
                    )}
                >
                    <Mail className="w-4 h-4" />
                    Email
                </button>
                <button
                    type="button"
                    onClick={() => { setLoginMethod("mobile"); setIsOtpSent(false); clearErrors(); }}
                    className={cn(
                        "flex items-center justify-center gap-2 p-2 text-sm font-medium rounded-md transition-all",
                        loginMethod === "mobile"
                            ? "bg-background text-foreground shadow-sm ring-1 ring-black/5"
                            : "text-muted-foreground hover:bg-background/50 hover:text-foreground"
                    )}
                >
                    <Smartphone className="w-4 h-4" />
                    Mobile
                </button>

            </div>

            <form onSubmit={onSubmit} noValidate>
                <div className="grid gap-4">
                    {formError && (
                        <div role="alert" aria-live="assertive" className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-800 animate-in fade-in slide-in-from-top-1 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-200">
                            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                            <div>
                                <p>{formError}</p>
                                {rateLimitRemaining > 0 && (
                                    <p className="mt-1 font-medium">Try again in {formatRetryDuration(rateLimitRemaining)}.</p>
                                )}
                            </div>
                        </div>
                    )}

                    {loginMethod === "email" ? (
                        <>
                            {/* Email Mode Toggle */}
                            <div className="flex justify-end mb-2">
                                <button
                                    type="button"
                                    onClick={() => {
                                        setEmailMode(emailMode === "password" ? "otp" : "password")
                                        setIsEmailOtpSent(false)
                                        clearErrors()
                                    }}
                                    className="text-xs text-primary hover:text-primary/80 transition-colors flex items-center gap-1"
                                >
                                    {emailMode === "password" ? (
                                        <>
                                            <KeyRound className="w-3 h-3" />
                                            Login via OTP
                                        </>
                                    ) : (
                                        <>
                                            <KeyRound className="w-3 h-3" />
                                            Login via Password
                                        </>
                                    )}
                                </button>
                            </div>

                            <div className="grid gap-2">
                                <Label htmlFor="email">Email</Label>
                                <div className="flex gap-2">
                                    <Input
                                        id="email"
                                        placeholder="name@example.com"
                                        type="email"
                                        autoCapitalize="none"
                                        autoComplete="email"
                                        autoCorrect="off"
                                        disabled={isLoading || (emailMode === "otp" && isEmailOtpSent)}
                                        value={email}
                                        className={fieldErrors.email ? "border-red-500 focus-visible:ring-red-500" : undefined}
                                        aria-invalid={Boolean(fieldErrors.email)}
                                        aria-describedby={fieldErrors.email ? "email-error" : undefined}
                                        onChange={(e) => {
                                            setEmail(e.target.value)
                                            setFieldErrors((errors) => ({ ...errors, email: undefined }))
                                            setFormError((current) => rateLimitRemaining > 0 ? current : null)
                                        }}
                                    />
                                    {emailMode === "otp" && !isEmailOtpSent && (
                                        <Button
                                            type="button"
                                            variant="outline"
                                            onClick={handleSendEmailOtp}
                                            disabled={isLoading || !email}
                                        >
                                            Get OTP
                                        </Button>
                                    )}
                                </div>
                                {fieldErrors.email && <p id="email-error" className="text-sm text-red-600 dark:text-red-400">{fieldErrors.email}</p>}
                            </div>

                            {emailMode === "password" ? (
                                <div className="grid gap-2 animate-in fade-in slide-in-from-top-2">
                                    <div className="flex items-center justify-between">
                                        <Label htmlFor="password">Password</Label>
                                        <Link
                                            href="/forgot-password"
                                            className="text-xs text-primary hover:text-primary/80 transition-colors"
                                        >
                                            Forgot?
                                        </Link>
                                    </div>
                                    <div className="relative">
                                        <Input
                                            id="password"
                                            placeholder="••••••••"
                                            type={showPassword ? "text" : "password"}
                                            autoCapitalize="none"
                                            autoComplete="current-password"
                                            disabled={isLoading}
                                            value={password}
                                            className={fieldErrors.password ? "border-red-500 focus-visible:ring-red-500" : undefined}
                                            aria-invalid={Boolean(fieldErrors.password)}
                                            aria-describedby={fieldErrors.password ? "password-error" : undefined}
                                            onChange={(e) => {
                                                setPassword(e.target.value)
                                                setFieldErrors((errors) => ({ ...errors, password: undefined }))
                                                setFormError((current) => rateLimitRemaining > 0 ? current : null)
                                            }}
                                        />
                                        <button
                                            type="button"
                                            className="absolute right-3 top-2.5 text-muted-foreground hover:text-foreground"
                                            onClick={() => setShowPassword(!showPassword)}
                                        >
                                            {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                                        </button>
                                    </div>
                                    {fieldErrors.password && <p id="password-error" className="text-sm text-red-600 dark:text-red-400">{fieldErrors.password}</p>}
                                    <div className="flex justify-end mt-1">
                                        <button
                                            type="button"
                                            onClick={onPasswordlessToggle}
                                            className="text-xs text-primary hover:text-primary/80 transition-colors underline-offset-4 hover:underline font-medium"
                                        >
                                            Sign in without password
                                        </button>
                                    </div>
                                </div>
                            ) : (
                                isEmailOtpSent && (
                                    <div className="grid gap-2 animate-in fade-in slide-in-from-top-2">
                                        <div className="flex items-center justify-between">
                                            <Label htmlFor="emailOtp">Enter OTP</Label>
                                            <button
                                                type="button"
                                                className="text-xs text-primary hover:text-primary/80"
                                                onClick={() => setIsEmailOtpSent(false)}
                                            >
                                                Change email
                                            </button>
                                        </div>
                                        <Input
                                            id="emailOtp"
                                            placeholder="Enter 6 digit OTP"
                                            type="text"
                                            maxLength={6}
                                            disabled={isLoading}
                                            value={emailOtp}
                                            className={fieldErrors.otp ? "border-red-500 focus-visible:ring-red-500" : undefined}
                                            aria-invalid={Boolean(fieldErrors.otp)}
                                            aria-describedby={fieldErrors.otp ? "email-otp-error" : undefined}
                                            onChange={(e) => {
                                                const val = e.target.value.replace(/\D/g, '').slice(0, 6);
                                                setEmailOtp(val);
                                                setFieldErrors((errors) => ({ ...errors, otp: undefined }));
                                                setFormError((current) => rateLimitRemaining > 0 ? current : null)
                                            }}
                                        />
                                        {fieldErrors.otp && <p id="email-otp-error" className="text-sm text-red-600 dark:text-red-400">{fieldErrors.otp}</p>}
                                        <div className="flex justify-end mt-1">
                                            <button
                                                type="button"
                                                className={cn(
                                                    "text-xs font-medium transition-colors",
                                                    emailTimeLeft > 0 
                                                        ? "text-muted-foreground cursor-not-allowed" 
                                                        : "text-primary hover:text-primary/80"
                                                )}
                                                onClick={handleSendEmailOtp}
                                                disabled={isLoading || emailTimeLeft > 0}
                                            >
                                                {emailTimeLeft > 0 ? `Resend OTP in ${emailTimeLeft}s` : "Resend OTP"}
                                            </button>
                                        </div>
                                    </div>
                                )
                            )}
                        </>
                    ) : (
                        <>
                            <div className="grid gap-2">
                                <Label htmlFor="mobile">Mobile Number</Label>
                                <div className="flex gap-2">
                                    <div className="relative flex-1">
                                        <span className="absolute left-3 top-2.5 text-sm text-muted-foreground border-r border-slate-300 pr-2 h-5 flex items-center">
                                            +91
                                        </span>
                                        <Input
                                            id="mobile"
                                            placeholder="9876543210"
                                            type="tel"
                                            maxLength={10}
                                            disabled={isLoading || isOtpSent}
                                            value={mobile}
                                            className="pl-16"
                                            onChange={(e) => {
                                                const val = e.target.value.replace(/\D/g, '').slice(0, 10);
                                                setMobile(val);
                                                setFieldErrors((errors) => ({ ...errors, otp: undefined }));
                                                setFormError((current) => rateLimitRemaining > 0 ? current : null)
                                            }}
                                        />
                                    </div>
                                    {!isOtpSent && (
                                        <Button
                                            type="button"
                                            variant="outline"
                                            onClick={handleSendOtp}
                                            disabled={isLoading || mobile.length < 10}
                                        >
                                            Get OTP
                                        </Button>
                                    )}
                                </div>
                            </div>
                            {isOtpSent && (
                                <div className="grid gap-2 animate-in fade-in slide-in-from-top-2">
                                    <div className="flex items-center justify-between">
                                        <Label htmlFor="otp">Enter OTP</Label>
                                        <button
                                            type="button"
                                            className="text-xs text-primary hover:text-primary/80"
                                            onClick={() => {
                                                setIsOtpSent(false);
                                                setOtp("");
                                                // Clear so next send gets a fresh verifier
                                                recaptchaVerifierRef.current?.clear();
                                                recaptchaVerifierRef.current = null;
                                            }}
                                        >
                                            Change number
                                        </button>
                                    </div>
                                    <Input
                                        id="otp"
                                        placeholder="Enter 6 digit OTP"
                                        type="text"
                                        maxLength={6}
                                        disabled={isLoading}
                                        value={otp}
                                        className={fieldErrors.otp ? "border-red-500 focus-visible:ring-red-500" : undefined}
                                        aria-invalid={Boolean(fieldErrors.otp)}
                                        aria-describedby={fieldErrors.otp ? "mobile-otp-error" : undefined}
                                        onChange={(e) => {
                                            const val = e.target.value.replace(/\D/g, '').slice(0, 6);
                                            setOtp(val);
                                            setFieldErrors((errors) => ({ ...errors, otp: undefined }));
                                            setFormError((current) => rateLimitRemaining > 0 ? current : null)
                                        }}
                                    />
                                    {fieldErrors.otp && <p id="mobile-otp-error" className="text-sm text-red-600 dark:text-red-400">{fieldErrors.otp}</p>}
                                    <div className="flex justify-end mt-1">
                                        <button
                                            type="button"
                                            className={cn(
                                                "text-xs font-medium transition-colors",
                                                mobileTimeLeft > 0 
                                                    ? "text-muted-foreground cursor-not-allowed" 
                                                    : "text-primary hover:text-primary/80"
                                            )}
                                            onClick={handleSendOtp}
                                            disabled={isLoading || mobileTimeLeft > 0}
                                        >
                                            {mobileTimeLeft > 0 ? `Resend OTP in ${mobileTimeLeft}s` : "Resend OTP"}
                                        </button>
                                    </div>
                                </div>
                            )}
                        </>
                    )}

                    <Button disabled={isLoading || rateLimitRemaining > 0} className="w-full mt-2">
                        {isLoading && (
                            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                        )}
                        {isLoading
                            ? (loginMethod === "email" && emailMode === "password" ? "Signing in…" : "Verifying…")
                            : loginMethod === "email"
                                ? (emailMode === "otp" ? "Verify & Sign In" : "Sign In")
                                : "Verify & Sign In"}
                    </Button>
                </div>
            </form>
            <div id="recaptcha-container" />
        </div>
    )
}
