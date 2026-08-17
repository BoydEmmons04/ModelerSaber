import { z } from 'zod';

const bool = z
  .enum(['true', 'false', '1', '0'])
  .transform((v) => v === 'true' || v === '1');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('production'),
  PORT: z.coerce.number().int().positive().default(4000),

  SITE_URL: z.string().url(),

  DATABASE_URL: z.string().min(1),

  // Rotating this invalidates every session and CSRF token.
  SESSION_SECRET: z.string().min(32),

  // A left-over placeholder reaches Discord as a malformed client_id and comes
  // back as an opaque "Invalid Form Body" page, so reject it here instead.
  DISCORD_CLIENT_ID: z
    .string()
    .regex(/^\d{15,25}$/, 'must be the numeric Discord application ID (still a placeholder?)'),
  DISCORD_CLIENT_SECRET: z
    .string()
    .min(16, 'must be the Discord client secret (still a placeholder?)')
    .refine((v) => !/^(REPLACE_ME|CHANGE_ME)/i.test(v), 'is still set to a placeholder value'),
  DISCORD_REDIRECT_URI: z.string().url(),

  // Left blank until the operator fills it in; treat "" as "not set" rather
  // than refusing to boot.
  BOOTSTRAP_OWNER_DISCORD_ID: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z
      .string()
      .regex(/^\d{5,25}$/, 'must be a numeric Discord user ID')
      .optional(),
  ),

  UPLOAD_DIR: z.string().min(1).default('/data/uploads'),
  MAX_BUNDLE_BYTES: z.coerce.number().int().positive().default(262_144_000),
  // Largest cover file a user may upload. Any dimensions are accepted; the
  // image is normalised to a COVER_DIMENSION square on the way in. Sized for
  // animated GIFs, which are far heavier than a still frame.
  MAX_COVER_BYTES: z.coerce.number().int().positive().default(33_554_432),
  COVER_DIMENSION: z.coerce.number().int().positive().default(512),
  // 'cover' fills the square and crops the overflow; 'contain' fits the whole
  // image inside it and pads with transparency.
  COVER_FIT: z.enum(['cover', 'contain']).default('cover'),
  // Budget for a stored still cover; encoder quality steps down until it fits.
  COVER_MAX_STORED_BYTES: z.coerce.number().int().positive().default(512_000),
  // Animated covers keep every frame, so they get a much larger budget.
  COVER_MAX_STORED_BYTES_ANIMATED: z.coerce.number().int().positive().default(4_194_304),
  // Frames beyond this are dropped, bounding both encode time and file size.
  COVER_MAX_FRAMES: z.coerce.number().int().positive().default(150),

  CLAMAV_ENABLED: bool.default('true'),
  CLAMAV_HOST: z.string().default('clamav'),
  CLAMAV_PORT: z.coerce.number().int().positive().default(3310),
  CLAMAV_TIMEOUT_MS: z.coerce.number().int().positive().default(180_000),

  // nginx sets X-Accel-Redirect-friendly headers; disable for local dev.
  X_ACCEL_ENABLED: bool.default('true'),
  X_ACCEL_PREFIX: z.string().default('/_protected'),

  // Number of reverse proxies in front of the app. Determines how far back
  // in X-Forwarded-For the real client IP is. Wrong values allow IP spoofing.
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(1),

  // Unlocks the admin Dev tab, which can attribute an upload to any Discord ID.
  // Off unless explicitly set, and refused outright on a non-local site — see
  // the guard below.
  DEV_TOOLS_ENABLED: bool.default('false'),

  // Outbound politeness toward modelsaber.com during a bulk import. Every
  // request is serialized and spaced by at least this interval.
  MODELSABER_MIN_INTERVAL_MS: z.coerce.number().int().min(100).default(600),
  MODELSABER_MAX_RETRIES: z.coerce.number().int().min(1).max(10).default(5),
  MODELSABER_TIMEOUT_MS: z.coerce.number().int().positive().default(120_000),

  SESSION_TTL_HOURS: z.coerce.number().int().positive().default(24 * 14),
  SESSION_IDLE_TIMEOUT_HOURS: z.coerce.number().int().positive().default(24 * 3),
});

const parsed = schema.safeParse(process.env);

if (!parsed.success) {
  const issues = parsed.error.issues
    .map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`)
    .join('\n');
  console.error(`Invalid environment configuration:\n${issues}`);
  process.exit(1);
}

const siteHost = new URL(parsed.data.SITE_URL).hostname;
const isLocalSite =
  siteHost === 'localhost' || siteHost === '127.0.0.1' || siteHost === '::1' || siteHost === '[::1]';

// The dev tools let an admin publish content under someone else's Discord
// identity. That is fine on a workstation and unacceptable on a live site, so
// rather than trusting NODE_ENV — which this project sets to "production" even
// locally — the guard is the site's own hostname, and it refuses to start
// rather than quietly disabling itself.
if (parsed.data.DEV_TOOLS_ENABLED && !isLocalSite) {
  console.error(
    `Refusing to start: DEV_TOOLS_ENABLED is true but SITE_URL is ${parsed.data.SITE_URL}.\n` +
      'The developer tools can attribute uploads to arbitrary Discord accounts and are only\n' +
      'permitted when the site is served from localhost. Set DEV_TOOLS_ENABLED=false.',
  );
  process.exit(1);
}

export const config = Object.freeze({
  ...parsed.data,
  isProduction: parsed.data.NODE_ENV === 'production',
  siteOrigin: new URL(parsed.data.SITE_URL).origin,
  isLocalSite,
});

export type Config = typeof config;
