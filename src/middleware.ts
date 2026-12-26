import { NextResponse, type NextRequest } from 'next/server';

/**
 * 学生端路由守卫（2026-12-26）
 *
 * 规则：
 *  - (site) 下所有页面（/、/map、/animals、/scan、/report、/chat、/agent、/data、/photos…）
 *    需要有效的 `ss_student` 会话 cookie；没有 / 伪造 / 过期 → 302 到 /login?next=<原地址>。
 *  - /login：已登录则直接送回 next（或首页）；未登录正常渲染。
 *  - /admin 整段不归这里管（管理端有自己的 ss_admin 门禁，见 lib/admin/guard.ts）。
 *  - /api、/_next、静态资源与图片/上传不拦 —— 接口有自己的鉴权，不让页面守卫误伤。
 *
 * 为什么在 middleware 里做而不是只在组件 useEffect 里 router.replace：
 *   服务端重定向在首帧之前发生，未登录用户看不到一帧受保护内容，也不会白白请求页面数据；
 *   同时客户端二次跳转（Link / router.push）也会经过 middleware，行为一致。
 *
 * 这里只校验 cookie 的 HMAC 签名（与 lib/auth/student.ts 同一算法，Edge Web Crypto 实现），
 * 不查库（Edge 不能连 Prisma）；用户是否存在等由页面/接口侧现有逻辑兜底。
 */

const STUDENT_COOKIE = 'ss_student';
const TEXT = new TextEncoder();

function signingSecret(): string {
  return process.env.NEXTAUTH_SECRET ?? 'stray-star-insecure-dev-secret';
}

/** 与 lib/auth/student.ts 的 signStudentCookie 同口径：HMAC-SHA256(secret, `student:${userId}`) 的 hex */
async function signStudent(userId: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    TEXT.encode(signingSecret()),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, TEXT.encode(`student:${userId}`));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** 常数时间比较，避免用 === 泄露摘要前缀信息 */
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function hasValidStudentSession(value: string | undefined): Promise<boolean> {
  if (!value) return false;
  const dot = value.indexOf('.');
  if (dot <= 0 || dot === value.length - 1) return false;
  const userId = value.slice(0, dot);
  const mac = value.slice(dot + 1);
  const want = await signStudent(userId);
  return safeEqual(mac, want);
}

/** 只接受站内相对路径，防开放重定向；不以 /login 自身为 next */
function safeNext(raw: string | null): string {
  if (!raw) return '/';
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\')) return '/';
  if (raw === '/login' || raw.startsWith('/login?') || raw.startsWith('/login/')) return '/';
  return raw;
}

export async function middleware(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const authed = await hasValidStudentSession(request.cookies.get(STUDENT_COOKIE)?.value);

  // 登录页：已登录不留在这里，直接送回原页面
  if (pathname === '/login') {
    if (authed) {
      const next = safeNext(request.nextUrl.searchParams.get('next'));
      return NextResponse.redirect(new URL(next, request.url));
    }
    return NextResponse.next();
  }

  if (authed) return NextResponse.next();

  const loginUrl = new URL('/login', request.url);
  // 根路径不用带 next（登录后默认就是 /）；其余页面带上，登录成功后可回到原处
  if (pathname !== '/') loginUrl.searchParams.set('next', pathname + search);
  return NextResponse.redirect(loginUrl);
}

export const config = {
  // 放行：API、Next 内部资源、静态图/上传、管理端整段（自带 ss_admin 门禁）
  matcher: ['/((?!api|_next|images|uploads|favicon.ico|robots.txt|sitemap.xml|admin).*)'],
};
