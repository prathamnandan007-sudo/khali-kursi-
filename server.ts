import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const GST_STATE_CODES: Record<string, string> = {
  '01': 'Jammu & Kashmir',
  '02': 'Himachal Pradesh',
  '03': 'Punjab',
  '04': 'Chandigarh',
  '05': 'Uttarakhand',
  '06': 'Haryana',
  '07': 'Delhi',
  '08': 'Rajasthan',
  '09': 'Uttar Pradesh',
  '10': 'Bihar',
  '11': 'Sikkim',
  '12': 'Arunachal Pradesh',
  '13': 'Nagaland',
  '14': 'Manipur',
  '15': 'Mizoram',
  '16': 'Tripura',
  '17': 'Meghalaya',
  '18': 'Assam',
  '19': 'West Bengal',
  '20': 'Jharkhand',
  '21': 'Odisha',
  '22': 'Chhattisgarh',
  '23': 'Madhya Pradesh',
  '24': 'Gujarat',
  '26': 'Dadra & Nagar Haveli and Daman & Diu',
  '27': 'Maharashtra',
  '28': 'Andhra Pradesh (Old)',
  '29': 'Karnataka',
  '30': 'Goa',
  '31': 'Lakshadweep',
  '32': 'Kerala',
  '33': 'Tamil Nadu',
  '34': 'Puducherry',
  '35': 'Andaman & Nicobar Islands',
  '36': 'Telangana',
  '37': 'Andhra Pradesh',
  '38': 'Ladakh',
  '97': 'Other Territory',
  '99': 'Centre Jurisdiction',
};

const PAN_ENTITY_TYPES: Record<string, string> = {
  P: 'Individual / Proprietor',
  C: 'Company',
  F: 'Partnership Firm / LLP',
  H: 'Hindu Undivided Family (HUF)',
  T: 'Trust',
  A: 'Association of Persons (AOP)',
  B: 'Body of Individuals (BOI)',
  L: 'Local Authority',
  G: 'Government',
  J: 'Artificial Juridical Person',
};

const MOD36_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

interface GstinValidationResult {
  valid: boolean;
  gstin: string;
  error?: string;
  expectedChecksum?: string;
  decoded?: {
    stateCode: string;
    stateName: string;
    pan: string;
    entityType: string;
    entityNumber: string;
  };
}

function validateGstinChecksum(rawInput: string): GstinValidationResult {
  const gstin = String(rawInput || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');

  if (gstin.length !== 15) {
    return {
      valid: false,
      gstin,
      error: `GSTIN must be exactly 15 characters (got ${gstin.length}).`,
    };
  }

  const stateCode = gstin.slice(0, 2);
  const stateName = GST_STATE_CODES[stateCode];
  if (!stateName) {
    return {
      valid: false,
      gstin,
      error: `Invalid Indian GST state code "${stateCode}".`,
    };
  }

  const pan = gstin.slice(2, 12);
  if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(pan)) {
    return {
      valid: false,
      gstin,
      error: 'Characters 3–12 must be a valid 10-character PAN (e.g. ABCDE1234F).',
    };
  }

  if (!/^[1-9A-Z]$/.test(gstin[12])) {
    return {
      valid: false,
      gstin,
      error: 'Character 13 (entity registration number) must be 1–9 or A–Z.',
    };
  }

  if (gstin[13] !== 'Z') {
    return {
      valid: false,
      gstin,
      error: 'Character 14 of a valid Indian GSTIN must be "Z".',
    };
  }

  if (!/^[0-9A-Z]$/.test(gstin[14])) {
    return {
      valid: false,
      gstin,
      error: 'Character 15 (check digit) must be alphanumeric.',
    };
  }

  // Official GSTN Mod-36 checksum calculation
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const codePoint = MOD36_CHARS.indexOf(gstin[i]);
    if (codePoint < 0) {
      return { valid: false, gstin, error: 'GSTIN contains invalid characters.' };
    }
    const factor = i % 2 === 0 ? 1 : 2;
    const product = codePoint * factor;
    sum += Math.floor(product / 36) + (product % 36);
  }
  const checkCodePoint = (36 - (sum % 36)) % 36;
  const expectedChecksum = MOD36_CHARS[checkCodePoint];

  if (gstin[14] !== expectedChecksum) {
    return {
      valid: false,
      gstin,
      expectedChecksum,
      error: `Official GSTN check digit mismatch at character 15 (got "${gstin[14]}", expected "${expectedChecksum}").`,
    };
  }

  const entityType = PAN_ENTITY_TYPES[pan[3]] || 'Registered Taxpayer';

  return {
    valid: true,
    gstin,
    decoded: {
      stateCode,
      stateName,
      pan,
      entityType,
      entityNumber: gstin[12],
    },
  };
}

interface LiveRegistryPayload {
  found: boolean;
  status?: string;
  legalName?: string;
  tradeName?: string;
  registrationDate?: string;
  constitution?: string;
  taxpayerType?: string;
  address?: string;
  provider?: string;
  error?: string;
}

async function queryOfficialGspRegistry(gstin: string): Promise<LiveRegistryPayload | null> {
  const apiKey = (process.env.GSTIN_API_KEY || '').trim();
  if (!apiKey) {
    return null;
  }

  const provider = (process.env.GSTIN_API_PROVIDER || 'gstincheck').trim().toLowerCase();
  const safeGstin = encodeURIComponent(gstin);

  try {
    if (provider === 'appyflow') {
      const url = `https://appyflow.in/api/verifyGST?gstNo=${safeGstin}&key_secret=${encodeURIComponent(
        apiKey
      )}`;
      const response = await fetch(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) {
        return {
          found: false,
          provider: 'AppyFlow GSP',
          error: `GSP registry responded with HTTP ${response.status}.`,
        };
      }
      const json = (await response.json()) as {
        error?: boolean;
        message?: string;
        taxpayerInfo?: Record<string, unknown>;
      };
      if (json.error || !json.taxpayerInfo) {
        return {
          found: false,
          provider: 'AppyFlow GSP',
          error: json.message || 'Taxpayer record not found in GSTN registry.',
        };
      }
      const info = json.taxpayerInfo;
      return {
        found: true,
        provider: 'AppyFlow GSP',
        status: String(info.sts || 'Unknown'),
        legalName: String(info.lgnm || ''),
        tradeName: String(info.tradeNam || info.lgnm || ''),
        registrationDate: String(info.rgdt || ''),
        constitution: String(info.ctb || ''),
        taxpayerType: String(info.dty || ''),
        address:
          typeof info.pradr === 'object' && info.pradr && 'adr' in info.pradr
            ? String((info.pradr as { adr?: string }).adr || '')
            : '',
      };
    }

    // Default: GSTINCheck official GSP endpoint
    const url = `https://sheet.gstincheck.co.in/check/${encodeURIComponent(apiKey)}/${safeGstin}`;
    const response = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(8000),
    });

    if (!response.ok) {
      return {
        found: false,
        provider: 'GSTINCheck GSP',
        error: `GSP registry responded with HTTP ${response.status}.`,
      };
    }

    const json = (await response.json()) as {
      flag?: boolean;
      message?: string;
      data?: Record<string, unknown>;
    };

    if (!json.flag || !json.data) {
      return {
        found: false,
        provider: 'GSTINCheck GSP',
        error: json.message || 'GSTIN not found in the official GSTN database.',
      };
    }

    const data = json.data;
    return {
      found: true,
      provider: 'GSTINCheck GSP',
      status: String(data.sts || 'Unknown'),
      legalName: String(data.lgnm || ''),
      tradeName: String(data.tradeNam || data.lgnm || ''),
      registrationDate: String(data.rgdt || ''),
      constitution: String(data.ctb || ''),
      taxpayerType: String(data.dty || ''),
      address:
        typeof data.pradr === 'object' && data.pradr && 'adr' in data.pradr
          ? String((data.pradr as { adr?: string }).adr || '')
          : '',
    };
  } catch (err) {
    const isTimeout = err instanceof Error && err.name === 'TimeoutError';
    return {
      found: false,
      provider: 'GSP Registry',
      error: isTimeout
        ? 'Official GST registry request timed out. Please retry.'
        : 'Could not reach the GST registry API. Please try again or check on services.gst.gov.in.',
    };
  }
}

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  app.disable('x-powered-by');
  app.use(express.json({ limit: '16kb' }));

  app.post('/api/verify-gst', async (req, res) => {
    const rawGstin = typeof req.body?.gstin === 'string' ? req.body.gstin : '';
    const check = validateGstinChecksum(rawGstin);

    if (!check.valid) {
      res.status(400).json({
        validFormat: false,
        checksumValid: false,
        liveRegistryChecked: false,
        gstin: check.gstin,
        error: check.error,
        officialPortalUrl: 'https://services.gst.gov.in/services/searchtp',
      });
      return;
    }

    const liveResult = await queryOfficialGspRegistry(check.gstin);

    if (liveResult === null) {
      res.json({
        validFormat: true,
        checksumValid: true,
        liveRegistryChecked: false,
        gstin: check.gstin,
        decoded: check.decoded,
        officialPortalUrl: 'https://services.gst.gov.in/services/searchtp',
        message:
          'Official GSTN format and Mod-36 checksum passed. Add GSTIN_API_KEY in Secrets for automatic live GSTN registry lookup, or confirm directly on the official Government GST Portal.',
      });
      return;
    }

    if (!liveResult.found) {
      res.status(404).json({
        validFormat: true,
        checksumValid: true,
        liveRegistryChecked: true,
        gstin: check.gstin,
        decoded: check.decoded,
        officialPortalUrl: 'https://services.gst.gov.in/services/searchtp',
        error: liveResult.error || 'GSTIN was not found in the official GSTN registry.',
      });
      return;
    }

    res.json({
      validFormat: true,
      checksumValid: true,
      liveRegistryChecked: true,
      gstin: check.gstin,
      decoded: check.decoded,
      registry: liveResult,
      officialPortalUrl: 'https://services.gst.gov.in/services/searchtp',
    });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.resolve(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build not found');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Khali Kursi server listening on http://localhost:${PORT}`);
  });
}

startServer();
