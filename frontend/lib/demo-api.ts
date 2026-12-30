// In-browser demo backend.
//
// When NEXT_PUBLIC_DEMO_MODE=true the axios client uses this adapter instead
// of calling the NestJS API. It mirrors the API's behaviour closely enough to
// demo the full workflow without a server or database:
//
// - Same seeded logins as backend/prisma/seed.ts (password123)
// - Tenant isolation: each user only sees invoices of their own organization
// - Role checks: only APPROVER can approve or reject (403 otherwise)
// - Status machine: DRAFT -> SUBMITTED -> APPROVED | REJECTED (400 otherwise)
// - 15% tax, pagination and status filtering, like InvoicesService
//
// Data lives in localStorage, so changes survive a page reload in that
// browser. "Reset demo data" is simply clearing the kefay_demo_db key.
import { AxiosError, AxiosHeaders } from 'axios';
import type { AxiosAdapter, AxiosResponse, InternalAxiosRequestConfig } from 'axios';
import type { AuthUser, Invoice, InvoiceStatus, Role } from './types';

const DB_KEY = 'kefay_demo_db';
const DEMO_PASSWORD = 'password123';
const TAX_RATE = 0.15;

interface DemoUser extends AuthUser {
  password: string;
}

interface DemoDb {
  users: DemoUser[];
  invoices: Invoice[];
}

const VALID_TRANSITIONS: Record<InvoiceStatus, InvoiceStatus[]> = {
  DRAFT: ['SUBMITTED'],
  SUBMITTED: ['APPROVED', 'REJECTED'],
  APPROVED: [],
  REJECTED: [],
};

function round2(value: number) {
  return Math.round(value * 100) / 100;
}

function money(value: number) {
  return round2(value).toFixed(2);
}

function uid() {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

function makeInvoice(
  orgId: string,
  number: string,
  customer: string,
  status: InvoiceStatus,
  items: Array<{ description: string; quantity: number; unitPrice: number }>,
  daysAgo: number,
): Invoice {
  const id = uid();
  const subtotal = round2(items.reduce((s, i) => s + i.quantity * i.unitPrice, 0));
  const tax = round2(subtotal * TAX_RATE);
  return {
    id,
    number,
    customer,
    status,
    subtotal: money(subtotal),
    tax: money(tax),
    total: money(subtotal + tax),
    orgId,
    createdAt: new Date(Date.now() - daysAgo * 86400000).toISOString(),
    lineItems: items.map((i) => ({
      id: uid(),
      description: i.description,
      quantity: i.quantity,
      unitPrice: money(i.unitPrice),
      invoiceId: id,
    })),
  };
}

function seed(): DemoDb {
  const acme = 'org_acme';
  const globex = 'org_globex';
  const user = (email: string, role: Role, orgId: string): DemoUser => ({
    id: uid(),
    email,
    role,
    orgId,
    password: DEMO_PASSWORD,
  });

  return {
    users: [
      user('staff@acme.test', 'STAFF', acme),
      user('approver@acme.test', 'APPROVER', acme),
      user('staff@globex.test', 'STAFF', globex),
      user('approver@globex.test', 'APPROVER', globex),
    ],
    invoices: [
      makeInvoice(acme, 'ACM-1001', 'Northwind Traders', 'APPROVED', [
        { description: 'Consulting services', quantity: 10, unitPrice: 150 },
        { description: 'On-site support', quantity: 2, unitPrice: 400 },
      ], 6),
      makeInvoice(acme, 'ACM-1002', 'Contoso Ltd', 'SUBMITTED', [
        { description: 'Software license', quantity: 5, unitPrice: 199 },
      ], 4),
      makeInvoice(acme, 'ACM-1003', 'Fabrikam Inc', 'DRAFT', [
        { description: 'Design services', quantity: 8, unitPrice: 120 },
      ], 2),
      makeInvoice(acme, 'ACM-1004', 'Tailspin Toys', 'SUBMITTED', [
        { description: 'ERP implementation', quantity: 1, unitPrice: 2500 },
        { description: 'User training', quantity: 3, unitPrice: 180 },
      ], 1),
      makeInvoice(acme, 'ACM-1005', 'Adventure Works', 'REJECTED', [
        { description: 'Hardware setup', quantity: 4, unitPrice: 95 },
      ], 3),
      makeInvoice(globex, 'GLX-2001', 'Initech', 'APPROVED', [
        { description: 'Cloud hosting', quantity: 12, unitPrice: 89.5 },
      ], 5),
      makeInvoice(globex, 'GLX-2002', 'Umbrella Corp', 'REJECTED', [
        { description: 'Custom integration', quantity: 3, unitPrice: 850 },
      ], 3),
    ],
  };
}

function load(): DemoDb {
  const raw = typeof window !== 'undefined' ? localStorage.getItem(DB_KEY) : null;
  if (raw) {
    try {
      return JSON.parse(raw) as DemoDb;
    } catch {
      // fall through to a fresh seed
    }
  }
  const db = seed();
  save(db);
  return db;
}

function save(db: DemoDb) {
  if (typeof window !== 'undefined') localStorage.setItem(DB_KEY, JSON.stringify(db));
}

// Demo tokens are just base64 JSON of the user id; there is no secret to protect.
function issueToken(user: DemoUser) {
  return `demo.${btoa(JSON.stringify({ sub: user.id }))}`;
}

function userFromToken(db: DemoDb, header: unknown): DemoUser | undefined {
  if (typeof header !== 'string' || !header.startsWith('Bearer demo.')) return undefined;
  try {
    const { sub } = JSON.parse(atob(header.slice('Bearer demo.'.length))) as { sub: string };
    return db.users.find((u) => u.id === sub);
  } catch {
    return undefined;
  }
}

function respond<T>(config: InternalAxiosRequestConfig, status: number, data: T): AxiosResponse<T> {
  const response: AxiosResponse<T> = {
    data,
    status,
    statusText: String(status),
    headers: new AxiosHeaders(),
    config,
    request: {},
  };
  if (status >= 400) {
    throw new AxiosError(
      (data as { message?: string })?.message ?? 'Request failed',
      String(status),
      config,
      {},
      response as AxiosResponse,
    );
  }
  return response;
}

function error(config: InternalAxiosRequestConfig, status: number, message: string): never {
  respond(config, status, { statusCode: status, message });
  throw new Error('unreachable');
}

function parseBody(data: unknown) {
  if (typeof data === 'string') {
    try {
      return JSON.parse(data);
    } catch {
      return {};
    }
  }
  return data ?? {};
}

export const demoAdapter: AxiosAdapter = async (config) => {
  // Small delay so loading states behave like a real network call.
  await new Promise((r) => setTimeout(r, 250));

  const db = load();
  const method = (config.method ?? 'get').toLowerCase();
  const path = (config.url ?? '').replace(/^https?:\/\/[^/]+/, '').split('?')[0];

  if (method === 'post' && path === '/auth/login') {
    const { email, password } = parseBody(config.data) as { email?: string; password?: string };
    const user = db.users.find((u) => u.email.toLowerCase() === (email ?? '').toLowerCase());
    if (!user || user.password !== password) error(config, 401, 'Invalid email or password');
    const { password: _omit, ...publicUser } = user;
    void _omit;
    return respond(config, 201, { accessToken: issueToken(user), user: publicUser });
  }

  const authHeader =
    config.headers instanceof AxiosHeaders ? config.headers.get('Authorization') : undefined;
  const current = userFromToken(db, authHeader);
  if (!current) error(config, 401, 'Unauthorized');

  // Tenant scope: everything below only ever sees the caller's organization.
  const scoped = db.invoices.filter((i) => i.orgId === current.orgId);

  if (method === 'get' && path === '/invoices') {
    const params = (config.params ?? {}) as { status?: InvoiceStatus; page?: number; pageSize?: number };
    const page = Math.max(1, Number(params.page) || 1);
    const pageSize = Math.max(1, Number(params.pageSize) || 10);
    const filtered = scoped
      .filter((i) => !params.status || i.status === params.status)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return respond(config, 200, {
      items: filtered.slice((page - 1) * pageSize, page * pageSize),
      total: filtered.length,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(filtered.length / pageSize)),
    });
  }

  if (method === 'post' && path === '/invoices') {
    const body = parseBody(config.data) as {
      number?: string;
      customer?: string;
      lineItems?: Array<{ description: string; quantity: number; unitPrice: number }>;
    };
    if (!body.number || !body.customer || !body.lineItems?.length) {
      error(config, 400, 'Number, customer and at least one line item are required');
    }
    if (scoped.some((i) => i.number === body.number)) {
      error(config, 400, `Invoice number ${body.number} already exists`);
    }
    const invoice = makeInvoice(
      current.orgId,
      body.number,
      body.customer,
      'DRAFT',
      body.lineItems.map((li) => ({
        description: li.description,
        quantity: Number(li.quantity),
        unitPrice: Number(li.unitPrice),
      })),
      0,
    );
    db.invoices.push(invoice);
    save(db);
    return respond(config, 201, invoice);
  }

  const match = path.match(/^\/invoices\/([^/]+)\/(submit|approve|reject)$/);
  if (method === 'post' && match) {
    const [, id, action] = match;
    if (action !== 'submit' && current.role !== 'APPROVER') {
      error(config, 403, 'Only approvers can approve or reject invoices');
    }
    const invoice = scoped.find((i) => i.id === id);
    if (!invoice) error(config, 404, 'Invoice not found');
    const target: InvoiceStatus =
      action === 'submit' ? 'SUBMITTED' : action === 'approve' ? 'APPROVED' : 'REJECTED';
    if (!VALID_TRANSITIONS[invoice.status].includes(target)) {
      error(config, 400, `Cannot transition invoice from ${invoice.status} to ${target}`);
    }
    invoice.status = target;
    save(db);
    return respond(config, 201, invoice);
  }

  error(config, 404, `Cannot ${method.toUpperCase()} ${path}`);
};

export function resetDemoData() {
  if (typeof window !== 'undefined') localStorage.removeItem(DB_KEY);
}
