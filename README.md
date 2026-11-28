# Swasthify

Swasthify is a healthcare marketplace and operations platform serving patients, doctors, diagnostic labs, and administrators. Patients can find providers and services, book appointments or tests, pay online, and manage health information. Providers and administrators use dedicated portals to manage listings and platform operations.

## Product areas

- **Public website:** service information, specialties, health packages, and doctor and lab discovery.
- **Patient portal (`/me`):** profile, appointments, health records, reports, and account settings.
- **Doctor panel (`/doctor-panel`):** profile and onboarding, availability, campaigns, appointments, patients, analytics, packages, and settings.
- **Lab panel (`/lab-panel`):** profile and onboarding, campaigns, tests, appointments, reports, and settings.
- **Super admin (`/superAdmin`):** provider and document review, users, campaigns, appointments, packages, support, analytics, and platform configuration.

## Main workflows

1. Patients browse available providers or lab services and choose an active, verified offering.
2. The platform creates a pending booking and calculates its price, including applicable discounts and fees.
3. Patients pay through Razorpay. The server verifies the payment signature before confirming the booking.
4. Doctors and labs manage their profiles and offerings in their portals. Administrators review providers and oversee platform operations.

Unpaid pending appointments are eligible for cleanup after 30 minutes. Doctor package renewals and authentication rate-limit counter cleanup are processed by daily workers.

## Technology

- Next.js 16, React 19, TypeScript, and Tailwind CSS 4
- PostgreSQL with Prisma 7
- Role-based authentication using HTTP-only cookies, JWT, bcrypt, Firebase Identity Platform, and Google authentication
- Razorpay payments, AWS S3 file storage, and Resend email
- Gemini-powered healthcare assistant with locally stored retrieval data
- Recharts, TanStack Table, React Hook Form, Zod, Radix UI, and Lucide

## Requirements

- Node.js compatible with Next.js 16
- npm
- A PostgreSQL database
- Credentials for the external services used by the features you enable (Firebase, Razorpay, AWS S3, Resend, and Gemini)

## Local development

1. Install dependencies:

   ```bash
   npm install
   ```

   The post-install script generates the Prisma client.

2. Create a `.env` file in the project root and set at least `DATABASE_URL` and a strong `JWT_SECRET`. Configure the credentials for the features you intend to run; see [Environment variables](#environment-variables).

3. Apply database migrations:

   ```bash
   npx prisma migrate deploy
   ```

   This includes the shared sign-in rate-limit table used by `/api/auth/login`.

   Vercel builds run `prisma migrate deploy` automatically before `next build` through the `vercel-build` script. Ensure `DATABASE_URL` is available in the Vercel build environment.

4. Start the development server:

   ```bash
   npm run dev
   ```

Open [http://localhost:3000](http://localhost:3000).

## Available scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start the Next.js development server. |
| `npm run build` | Build the production application. |
| `npm run start` | Run the production build. |
| `npm run lint` | Run ESLint. |
| `npx prisma generate` | Generate the Prisma client. |
| `npx prisma migrate deploy` | Apply committed migrations to the configured database. |
| `npx prisma migrate dev` | Create and apply migrations during local schema development. |

## Environment variables

Set values in `.env` locally and in the deployment environment for production. Keep credentials private and do not commit `.env` files.

| Variable | Used for |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection used by Prisma. |
| `JWT_SECRET` | Signing and validating application sessions. Use a strong secret in production. |
| `NEXTAUTH_SECRET` | Optional secret used by OTP verification; falls back to `JWT_SECRET`. |
| `NEXT_PUBLIC_BASE_URL` | Public site URL used for generated metadata and sitemap; defaults to `https://swasthify.in`. |
| `RAZORPAY_LIVE_API_KEY`, `RAZORPAY_SECRET_API_KEY` | Razorpay checkout and server-side payment verification. |
| `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_BUCKET` | S3 uploads and document storage. |
| `RESEND_API_KEY` | Transactional email delivery. |
| `GEMINI_API_KEY` | Chatbot responses and embedding generation. |
| `NEXT_PUBLIC_FIREBASE_API_KEY`, `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN`, `NEXT_PUBLIC_FIREBASE_PROJECT_ID`, `NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET`, `NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID`, `NEXT_PUBLIC_FIREBASE_APP_ID` | Firebase client configuration for web authentication. |
| `NEXT_PUBLIC_MOBILE_AUTH_API_KEY`, `NEXT_PUBLIC_MOBILE_AUTH_DOMAIN`, `NEXT_PUBLIC_MOBILE_AUTH_PROJECT_ID`, `NEXT_PUBLIC_MOBILE_AUTH_STORAGE_BUCKET` | Firebase client configuration for mobile OTP authentication. |
| `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY` | Firebase Admin credentials for server-side Firebase operations. Store private keys securely; encode newlines as `\\n` if required by your environment. |
| `MOBILE_FIREBASE_PROJECT_ID`, `MOBILE_FIREBASE_CLIENT_EMAIL`, `MOBILE_FIREBASE_PRIVATE_KEY` | Firebase Admin credentials for mobile identity verification. |
| `CRON_SECRET` | Optional bearer-token protection for scheduled worker endpoints. Configure this in production when invoking workers. |
| `DOCTOR_PACKAGE_GRACE_DAYS` | Optional doctor package renewal grace period in days; defaults to `7`. |

## Scheduled workers

Configure the deployment scheduler to call:

- `/api/worker/cleanup-appointments` for unpaid pending appointment cleanup.
- `/api/worker/doctor-package-renewals` daily at 02:00 UTC for package renewals.
- `/api/worker/cleanup-auth-rate-limits` daily at 02:17 UTC to remove expired sign-in rate-limit counters.

Set `CRON_SECRET` in production and send `Authorization: Bearer <CRON_SECRET>` with worker requests. The auth rate-limit cleanup worker requires this secret.

## Project structure

| Path | Contents |
| --- | --- |
| [`app/`](./app) | Public pages, role-specific portals, layouts, and API routes. |
| [`components/`](./components) | Shared interface and feature components. |
| [`hooks/`](./hooks) | Reusable React hooks. |
| [`lib/`](./lib) | Database, authentication, payments, storage, email, validation, and domain helpers. |
| [`prisma/`](./prisma) | Prisma schema and database migrations. |
| [`public/`](./public) | Static images, icons, and chatbot knowledge data. |
| [`scripts/`](./scripts) | Project utility scripts. |
| [`middleware.js`](./middleware.js) | Role-aware route protection and redirects. |

## Database

The data model includes users and role-specific profiles; provider campaigns and lab tests; appointments, payments, platform fees, coupons, and queue numbers; and health records, reports, documents, notifications, reviews, support tickets, and analytics.
