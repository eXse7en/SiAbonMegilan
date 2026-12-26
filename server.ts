import express from 'express';
import cors from 'cors';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleSpreadsheet } from 'google-spreadsheet';
import { JWT } from 'google-auth-library';
import { Resend } from 'resend';
import jpeg from 'jpeg-js';
import { PNG } from 'pngjs';

// Password hashing & timing-safe verification (backwards compatible with legacy plaintext rows)
function hashPassword(plain: string): string {
  const clean = String(plain || '').trim();
  if (!clean) return '';
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(clean, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

function verifyPassword(input: string, stored: string): boolean {
  const cleanInput = String(input || '').trim();
  const cleanStored = String(stored || '').trim();
  if (!cleanInput || !cleanStored) return false;
  if (cleanStored.startsWith('scrypt$')) {
    const parts = cleanStored.split('$');
    if (parts.length !== 3) return false;
    const [, salt, hashHex] = parts;
    try {
      const derived = crypto.scryptSync(cleanInput, salt, 64);
      const expected = Buffer.from(hashHex, 'hex');
      if (derived.length !== expected.length) return false;
      return crypto.timingSafeEqual(derived, expected);
    } catch {
      return false;
    }
  }
  const a = Buffer.from(cleanInput, 'utf8');
  const b = Buffer.from(cleanStored, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

// Initialize Resend
const resend = process.env.RESEND_API_KEY ? new Resend(process.env.RESEND_API_KEY) : null;

async function startServer() {
  const app = express();
  const PORT = parseInt(process.env.PORT || '3000');

  app.use(cors());
  app.use(express.json({ limit: '50mb' }));
  app.use(express.urlencoded({ limit: '50mb', extended: true }));

  // In-Memory Fallback Database (Populated only via env vars or runtime registration/setup)
  const db = {
    admins: [] as any[],
    users: [] as any[],
    employees: [] as any[],
    attendance: [],
    locations: [
      { id: 1, name: 'Kantor Induk', lat: -7.250445, lng: 112.768845, radius: 300 },
    ],
    settings: {
      appName: 'Si Abon Elite App',
      companyName: 'Puskesmas Sehat',
      headName: 'Dr. Budi Santoso',
      address: 'Jl. Kesehatan No. 1, Kota Sehat',
      mainLocation: '-7.250445, 112.768845',
      tolerance: 15,
      generalSettings: {
        appName: 'Si Abon Elite App',
        companyName: 'Puskesmas Sehat',
        headName: 'Dr. Budi Santoso',
        address: 'Jl. Kesehatan No. 1, Kota Sehat',
        mainLocation: '-7.250445, 112.768845',
      },
      absensiSettings: {
        tolerance: '15',
        enableCountdown: true,
        enableEarlyCheckout: true,
        enableLateCheckIn: true,
      },
    },
    activitySchedules: [] as any[],
    senamAttendance: [] as any[],
    apelAttendance: [] as any[]
  };

  // Google Spreadsheet Setup
  let doc: GoogleSpreadsheet | null = null;
  let isDocLoaded = false;
  let docLoadPromise: Promise<void> | null = null;
  
  // Cache for spreadsheet data
  const cache: { [key: string]: { data: any; timestamp: number } } = {};
    const inFlightRequests: { [key: string]: Promise<any> } = {};
  const CACHE_DURATION = 5 * 60 * 1000; // 5 minutes cache
  const syncedSheets = new Set<string>();
  
  async function getCachedData(key: string, fetchFn: () => Promise<any>) {
    if (cache[key] && Date.now() - cache[key].timestamp < CACHE_DURATION) {
      return cache[key].data;
    }
    if (inFlightRequests[key]) {
      return inFlightRequests[key];
    }
    const promise = fetchFn().then(data => {
      cache[key] = { data, timestamp: Date.now() };
      return data;
    }).finally(() => {
      delete inFlightRequests[key];
    });
    inFlightRequests[key] = promise;
    return promise;
  }
  if (process.env.SPREADSHEET_ID && process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL && process.env.GOOGLE_PRIVATE_KEY) {
    try {
      let privateKey = process.env.GOOGLE_PRIVATE_KEY;
      privateKey = privateKey.replace(/\\\\n/g, '\n').replace(/\\n/g, '\n');
      if (!privateKey.includes('\n')) {
        privateKey = privateKey.replace(/-----BEGIN PRIVATE KEY-----/, '-----BEGIN PRIVATE KEY-----\n')
          .replace(/-----END PRIVATE KEY-----/, '\n-----END PRIVATE KEY-----\n')
          .replace(/(.{64})/g, '$1\n');
      }
      console.log('Attempting to connect to Google Sheets...');
      const serviceAccountAuth = new JWT({
        email: process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL,
        key: privateKey,
        scopes: ['https://www.googleapis.com/auth/spreadsheets'],
      });
      doc = new GoogleSpreadsheet(process.env.SPREADSHEET_ID, serviceAccountAuth);
      await doc.loadInfo();
      isDocLoaded = true;
      console.log('Google Spreadsheet connected successfully:', doc.title);
    } catch (error) {
      console.error('Failed to connect to Google Spreadsheet:', error);
      doc = null;
    }
  } else {
    console.warn('Google Sheets environment variables are missing.');
  }

  // Helper to get or create sheet
  async function getSheet(title: string) {
    if (!doc) {
      console.error(`Cannot get sheet '${title}': Spreadsheet not connected.`);
      return null;
    }
    try {
      // Ensure doc is loaded
      if (!isDocLoaded) {
        if (!docLoadPromise) {
          docLoadPromise = (async () => {
            try {
              if (doc) await doc.loadInfo();
              isDocLoaded = true;
            } finally {
              docLoadPromise = null;
            }
          })();
        }
        await docLoadPromise;
      }
      const sheet = doc.sheetsByTitle[title];
      if (!sheet) {
        console.error(`Sheet '${title}' not found in spreadsheet.`);
        return null;
      }
      return sheet;
    } catch (error) {
      console.error(`Error getting sheet ${title}:`, error);
      return null;
    }
  }

  // Helper to get or create sheet
  async function getOrCreateSheet(title: string, headerValues: string[]) {
    let sheet = await getSheet(title);
    if (!sheet && doc) {
      sheet = await doc.addSheet({ title, headerValues });
      syncedSheets.add(title);
    } else if (sheet && !syncedSheets.has(title)) {
      try {
        await sheet.loadHeaderRow();
        const currentHeaders = sheet.headerValues;
        let headersChanged = false;
        const newHeaders = [...currentHeaders];
        for (const header of headerValues) {
          if (!newHeaders.includes(header)) {
            newHeaders.push(header);
            headersChanged = true;
          }
        }
        if (headersChanged) {
          await sheet.setHeaderRow(newHeaders);
        }
        syncedSheets.add(title);
      } catch (e) {
        // If sheet is empty, loadHeaderRow might throw. Set headers directly.
        await sheet.setHeaderRow(headerValues);
        syncedSheets.add(title);
      }
    }
    return sheet;
  }

  function getEnvInitialAdmin() {
    const nip = (process.env.INITIAL_ADMIN_NIP || '').trim();
    const password = (process.env.INITIAL_ADMIN_PASSWORD || '').trim();
    if (!nip || !password) return null;
    return {
      id: 'env-admin-1',
      nip,
      name: (process.env.INITIAL_ADMIN_NAME || 'Administrator').trim(),
      email: (process.env.INITIAL_ADMIN_EMAIL || '').trim(),
      phone: (process.env.INITIAL_ADMIN_PHONE || '').trim(),
      group: 'Superadmin',
      isActive: true,
      access: ['Dashboard', 'Absensi', 'Master Data', 'Sistem', 'Laporan'],
      password
    };
  }

  function getEnvInitialUser() {
    const nip = (process.env.INITIAL_USER_NIP || '').trim();
    const password = (process.env.INITIAL_USER_PASSWORD || '').trim();
    if (!nip || !password) return null;
    return {
      id: 'env-user-1',
      nip,
      name: (process.env.INITIAL_USER_NAME || 'Pegawai Awal').trim(),
      email: (process.env.INITIAL_USER_EMAIL || '').trim(),
      role: 'user',
      office: (process.env.INITIAL_USER_OFFICE || 'Kantor Induk').trim(),
      office2: '',
      gender: '',
      cluster: '',
      unit: '',
      password
    };
  }

  async function bootstrapInitialAccounts() {
    const envAdmin = getEnvInitialAdmin();
    const envUser = getEnvInitialUser();

    if (doc) {
      try {
        if (envAdmin) {
          const adminSheet = await getOrCreateSheet('Admins', ['id', 'name', 'nip', 'email', 'phone', 'group', 'isActive', 'access', 'password']);
          if (adminSheet) {
            const rows = await adminSheet.getRows();
            if (rows.length === 0) {
              await adminSheet.addRow({
                id: envAdmin.id,
                name: envAdmin.name,
                nip: envAdmin.nip,
                email: envAdmin.email,
                phone: envAdmin.phone,
                group: envAdmin.group,
                isActive: 'true',
                access: JSON.stringify(envAdmin.access),
                password: hashPassword(envAdmin.password)
              });
              delete cache['admins'];
              console.log('Initial Superadmin seeded to Admins sheet from environment.');
            }
          }
        }

        if (envUser) {
          const userSheet = await getOrCreateSheet('Users', ['id', 'nip', 'name', 'email', 'role', 'password', 'gender', 'cluster', 'unit', 'office', 'office2']);
          const hashedPwd = hashPassword(envUser.password);
          if (userSheet) {
            const rows = await userSheet.getRows();
            if (rows.length === 0) {
              await userSheet.addRow({
                id: envUser.id,
                nip: envUser.nip,
                name: envUser.name,
                email: envUser.email,
                role: 'user',
                password: hashedPwd,
                gender: '',
                cluster: '',
                unit: '',
                office: envUser.office,
                office2: ''
              });
              console.log('Initial user seeded to Users sheet from environment.');
            }
          }

          const empSheet = await getOrCreateSheet('Employees', ['id', 'name', 'nip', 'office', 'office2', 'email', 'gender', 'cluster', 'unit', 'password', 'photoUrl', 'photoUploadCount']);
          if (empSheet) {
            const empRows = await empSheet.getRows();
            if (!empRows.some(r => String(r.get('nip') || '').trim() === envUser.nip)) {
              await empSheet.addRow({
                id: envUser.id,
                name: envUser.name,
                nip: envUser.nip,
                office: envUser.office,
                office2: '',
                email: envUser.email,
                gender: '',
                cluster: '',
                unit: '',
                password: hashedPwd,
                photoUrl: '',
                photoUploadCount: '0'
              });
              delete cache['employees'];
            }
          }
        }
      } catch (error) {
        console.error('Error bootstrapping initial accounts to spreadsheet:', error);
      }
    } else {
      if (envAdmin && !db.admins.some(a => a.nip === envAdmin.nip)) {
        db.admins.push({
          ...envAdmin,
          password: hashPassword(envAdmin.password)
        });
      }
      if (envUser && !db.users.some(u => u.nip === envUser.nip)) {
        const hashedPwd = hashPassword(envUser.password);
        db.users.push({ ...envUser, password: hashedPwd });
        if (!db.employees.some(e => e.nip === envUser.nip)) {
          db.employees.push({
            id: envUser.id,
            name: envUser.name,
            nip: envUser.nip,
            office: envUser.office,
            office2: '',
            email: envUser.email,
            gender: '',
            cluster: '',
            unit: '',
            password: hashedPwd
          });
        }
      }
    }
  }

  await bootstrapInitialAccounts();

  // API Routes

  // --- Initial Installation Setup API ---
  app.get('/api/setup/status', async (req, res) => {
    const envAdmin = getEnvInitialAdmin();
    let hasStoredAdmin = false;

    if (doc) {
      try {
        const adminSheet = await getOrCreateSheet('Admins', ['id', 'name', 'nip', 'email', 'phone', 'group', 'isActive', 'access', 'password']);
        if (adminSheet) {
          const rows = await adminSheet.getRows();
          hasStoredAdmin = rows.length > 0;
        }
      } catch (error) {
        console.error('Error checking setup status:', error);
      }
    } else {
      hasStoredAdmin = db.admins.length > 0;
    }

    res.json({
      needsSetup: !envAdmin && !hasStoredAdmin,
      hasEnvAdmin: Boolean(envAdmin),
      hasDefaultEmployeePassword: Boolean((process.env.DEFAULT_EMPLOYEE_PASSWORD || '').trim())
    });
  });

  app.post('/api/setup/init', async (req, res) => {
    const envAdmin = getEnvInitialAdmin();
    if (envAdmin) {
      return res.status(403).json({ success: false, message: 'Admin awal sudah dikonfigurasi melalui environment variable.' });
    }

    const name = String(req.body.name || '').trim();
    const nip = String(req.body.nip || '').trim();
    const email = String(req.body.email || '').trim();
    const phone = String(req.body.phone || '').trim();
    const password = String(req.body.password || '').trim();

    if (!name || !nip || !password) {
      return res.status(400).json({ success: false, message: 'Nama, NIP/NIK, dan Kata Sandi wajib diisi.' });
    }
    if (password.length < 6) {
      return res.status(400).json({ success: false, message: 'Kata sandi minimal 6 karakter.' });
    }

    const adminPayload = {
      id: Date.now().toString(),
      name,
      nip,
      email,
      phone,
      group: 'Superadmin',
      isActive: true,
      access: ['Dashboard', 'Absensi', 'Master Data', 'Sistem', 'Laporan'],
      password: hashPassword(password)
    };

    if (doc) {
      try {
        const sheet = await getOrCreateSheet('Admins', ['id', 'name', 'nip', 'email', 'phone', 'group', 'isActive', 'access', 'password']);
        if (!sheet) {
          return res.status(500).json({ success: false, message: 'Spreadsheet tidak tersedia.' });
        }
        const existingRows = await sheet.getRows();
        if (existingRows.length > 0) {
          return res.status(403).json({ success: false, message: 'Pengaturan awal sudah selesai. Silakan login.' });
        }
        await sheet.addRow({
          ...adminPayload,
          isActive: 'true',
          access: JSON.stringify(adminPayload.access)
        });
        delete cache['admins'];
      } catch (error) {
        console.error('Error initializing first admin:', error);
        return res.status(500).json({ success: false, message: 'Gagal menyimpan akun Superadmin awal.' });
      }
    } else {
      if (db.admins.length > 0) {
        return res.status(403).json({ success: false, message: 'Pengaturan awal sudah selesai. Silakan login.' });
      }
      db.admins.push(adminPayload);
    }

    res.json({ success: true, message: 'Akun Superadmin awal berhasil dibuat. Silakan masuk.' });
  });

  // --- Employees API ---
  app.get('/api/employees', async (req, res) => {
    if (doc) {
      try {
        const employees = await getCachedData('employees', async () => {
          const sheet = await getOrCreateSheet('Employees', ['id', 'name', 'nip', 'office', 'office2', 'email', 'gender', 'cluster', 'unit', 'password', 'photoUrl', 'photoUploadCount']);
          if (sheet) {
            const rows = await sheet.getRows();
            return rows.map(row => ({
              id: row.get('id'),
              name: row.get('name'),
              nip: row.get('nip'),
              office: row.get('office'),
              office2: row.get('office2'),
              email: row.get('email'),
              gender: row.get('gender'),
              cluster: row.get('cluster'),
              unit: row.get('unit'),
              photoUrl: row.get('photoUrl'),
              photoUploadCount: row.get('photoUploadCount') ? parseInt(row.get('photoUploadCount'), 10) : 0
            }));
          }
          return [];
        });
        return res.json(employees);
      } catch (error) {
        console.error('Error fetching employees from spreadsheet:', error);
      }
    }
    res.json(db.employees.map(({ password: _pwd, ...rest }: any) => rest));
  });

  app.post('/api/employees', async (req, res) => {
    const employee = req.body || {};
    const defaultPwd = (process.env.DEFAULT_EMPLOYEE_PASSWORD || '').trim();
    const rawPassword = String(employee.password || defaultPwd || '').trim();
    const hashedPassword = rawPassword ? hashPassword(rawPassword) : '';
    const employeeToSave = {
      ...employee,
      office2: employee.office2 || '',
      password: hashedPassword
    };

    if (doc) {
      try {
        const sheet = await getOrCreateSheet('Employees', ['id', 'name', 'nip', 'office', 'office2', 'email', 'gender', 'cluster', 'unit', 'password', 'photoUrl', 'photoUploadCount']);
        if (sheet) {
          await sheet.addRow(employeeToSave);
          delete cache['employees'];
        }
      } catch (error) {
        console.error('Error saving employee to spreadsheet:', error);
      }
    } else {
      db.employees.push(employeeToSave);
    }
    res.json({
      success: true,
      message: rawPassword
        ? 'Karyawan berhasil ditambahkan dengan password default dari konfigurasi server.'
        : 'Karyawan berhasil ditambahkan. Karyawan dapat membuat password melalui menu Daftar.'
    });
  });

  app.post('/api/employees/bulk', async (req, res) => {
    const employeesData = req.body; // Array of employee objects
    
    if (!Array.isArray(employeesData)) {
      return res.status(400).json({ success: false, message: 'Data harus berupa array' });
    }

    const defaultPwd = (process.env.DEFAULT_EMPLOYEE_PASSWORD || '').trim();
    const preparedEmployees = employeesData.map(emp => {
      const rawPassword = String(emp.password || defaultPwd || '').trim();
      return {
        ...emp,
        office2: emp.office2 || '',
        password: rawPassword ? hashPassword(rawPassword) : ''
      };
    });

    if (doc) {
      try {
        const sheet = await getOrCreateSheet('Employees', ['id', 'name', 'nip', 'office', 'office2', 'email', 'gender', 'cluster', 'unit', 'password', 'photoUrl', 'photoUploadCount']);
        if (sheet) {
          await sheet.addRows(preparedEmployees);
          delete cache['employees'];
        }
      } catch (error) {
        console.error('Error saving bulk employees to spreadsheet:', error);
        return res.status(500).json({ success: false, message: `Gagal menyimpan data ke spreadsheet: ${error instanceof Error ? error.message : String(error)}` });
      }
    } else {
      db.employees.push(...preparedEmployees);
    }
    res.json({ success: true, message: `${employeesData.length} karyawan berhasil ditambahkan` });
  });

  app.delete('/api/employees/:id', async (req, res) => {
    const { id } = req.params;
    if (doc) {
      try {
        const sheet = await getSheet('Employees');
        if (sheet) {
          const rows = await sheet.getRows();
          const rowToDelete = rows.find(r => r.get('id') === id);
          if (rowToDelete) {
            await rowToDelete.delete();
            delete cache['employees'];
          }
        }
      } catch (error) {
        console.error('Error deleting employee from spreadsheet:', error);
      }
    } else {
      db.employees = db.employees.filter(e => e.id !== id);
    }
    res.json({ success: true, message: 'Karyawan berhasil dihapus' });
  });

  app.post('/api/employees/photo', async (req, res) => {
    const { nip, photoUrl } = req.body;
    
    if (!nip || !photoUrl) {
      return res.status(400).json({ success: false, message: 'Data tidak lengkap' });
    }

    if (doc) {
      try {
        const sheet = await getSheet('Employees');
        if (sheet) {
          const rows = await sheet.getRows();
          const empRow = rows.find(r => String(r.get('nip')) === String(nip));
          
          if (empRow) {
            const currentCount = empRow.get('photoUploadCount') ? parseInt(empRow.get('photoUploadCount'), 10) : 0;
            if (currentCount >= 5) {
              return res.status(400).json({ success: false, message: 'Batas unggah foto telah mencapai maksimal (5 kali).' });
            }
            
            empRow.set('photoUrl', photoUrl);
            empRow.set('photoUploadCount', String(currentCount + 1));
            await empRow.save();
            delete cache['employees'];
            
            return res.json({ 
              success: true, 
              message: `Foto berhasil disimpan. Sisa kesempatan: ${4 - currentCount} kali.`, 
              photoUrl, 
              photoUploadCount: currentCount + 1 
            });
          } else {
            return res.status(404).json({ success: false, message: 'Karyawan tidak ditemukan' });
          }
        }
      } catch (error) {
        console.error('Error updating profile photo:', error);
        return res.status(500).json({ success: false, message: 'Terjadi kesalahan sistem saat menyimpan foto.' });
      }
    }
    
    // For mock DB
    const emp = db.employees.find((e: any) => e.nip === nip) as any;
    if (emp) {
      const currentCount = emp.photoUploadCount || 0;
      if (currentCount >= 5) {
         return res.status(400).json({ success: false, message: 'Batas unggah foto telah mencapai maksimal (5 kali).' });
      }
      emp.photoUrl = photoUrl;
      emp.photoUploadCount = currentCount + 1;
      return res.json({ 
        success: true, 
        message: `Foto berhasil disimpan. Sisa kesempatan: ${4 - currentCount} kali.`, 
        photoUrl, 
        photoUploadCount: currentCount + 1 
      });
    }
    
    res.status(404).json({ success: false, message: 'Karyawan tidak ditemukan' });
  });

  // --- Admins API ---
  app.get('/api/admins', async (req, res) => {
    if (doc) {
      try {
        const admins = await getCachedData('admins', async () => {
          const sheet = await getOrCreateSheet('Admins', ['id', 'name', 'nip', 'email', 'phone', 'group', 'isActive', 'access', 'password']);
          if (sheet) {
            const rows = await sheet.getRows();
            return rows.map(row => ({
              id: row.get('id'),
              name: row.get('name'),
              nip: row.get('nip'),
              email: row.get('email'),
              phone: row.get('phone'),
              group: row.get('group'),
              isActive: String(row.get('isActive')).toLowerCase() === 'true',
              access: row.get('access') ? JSON.parse(row.get('access')) : []
            }));
          }
          return [];
        });
        return res.json(admins);
      } catch (error) {
        console.error('Error fetching admins from spreadsheet:', error);
      }
    }
    res.json(db.admins.map(({ password: _pwd, ...rest }: any) => rest));
  });

  app.post('/api/admins', async (req, res) => {
    const admin = req.body || {};
    const hashedPassword = admin.password ? hashPassword(admin.password) : '';

    if (doc) {
      try {
        const sheet = await getOrCreateSheet('Admins', ['id', 'name', 'nip', 'email', 'phone', 'group', 'isActive', 'access', 'password']);
        if (sheet) {
          await sheet.addRow({
            ...admin,
            password: hashedPassword,
            isActive: Boolean(admin.isActive).toString(),
            access: JSON.stringify(admin.access || [])
          });
          delete cache['admins'];
        }
      } catch (error) {
        console.error('Error saving admin to spreadsheet:', error);
      }
    } else {
      db.admins.push({
        ...admin,
        password: hashedPassword,
        isActive: Boolean(admin.isActive),
        access: admin.access || []
      });
    }
    res.json({ success: true, message: 'Admin berhasil ditambahkan' });
  });

  app.delete('/api/admins/:id', async (req, res) => {
    const { id } = req.params;
    if (doc) {
      try {
        const sheet = await getSheet('Admins');
        if (sheet) {
          const rows = await sheet.getRows();
          const rowToDelete = rows.find(r => String(r.get('id')) === String(id));
          if (rowToDelete) {
            await rowToDelete.delete();
            delete cache['admins'];
          }
        }
      } catch (error) {
        console.error('Error deleting admin from spreadsheet:', error);
      }
    } else {
      db.admins = db.admins.filter(a => String(a.id) !== String(id));
    }
    res.json({ success: true, message: 'Admin berhasil dihapus' });
  });

  app.put('/api/admins/:id', async (req, res) => {
    const { id } = req.params;
    const admin = req.body || {};
    if (doc) {
      try {
        const sheet = await getSheet('Admins');
        if (sheet) {
          const rows = await sheet.getRows();
          const rowToUpdate = rows.find(r => String(r.get('id')) === String(id));
          if (rowToUpdate) {
            rowToUpdate.set('name', admin.name);
            rowToUpdate.set('nip', admin.nip);
            rowToUpdate.set('email', admin.email);
            rowToUpdate.set('phone', admin.phone);
            rowToUpdate.set('group', admin.group);
            rowToUpdate.set('isActive', Boolean(admin.isActive).toString());
            rowToUpdate.set('access', JSON.stringify(admin.access || []));
            if (admin.password) rowToUpdate.set('password', hashPassword(admin.password));
            await rowToUpdate.save();
            delete cache['admins'];
          }
        }
      } catch (error) {
        console.error('Error updating admin in spreadsheet:', error);
        return res.status(500).json({ success: false, message: 'Gagal memperbarui admin di spreadsheet' });
      }
    } else {
      const idx = db.admins.findIndex(a => String(a.id) === String(id));
      if (idx !== -1) {
        db.admins[idx] = {
          ...db.admins[idx],
          ...admin,
          password: admin.password ? hashPassword(admin.password) : db.admins[idx].password
        };
      }
    }
    res.json({ success: true, message: 'Admin berhasil diperbarui' });
  });

  // --- Auth API ---
  app.post('/api/login', async (req, res) => {
    const nip = String(req.body.nip || '').trim();
    const password = String(req.body.password || '').trim();

    if (!nip || !password) {
      return res.status(401).json({ success: false, message: 'NIP dan Password wajib diisi' });
    }

    let user: any = null;
    let adminNipFoundInSheet = false;

    if (doc) {
      try {
        // Check Admins first
        const adminSheet = await getSheet('Admins');
        if (adminSheet) {
          const rows = await adminSheet.getRows();
          const matchedNipAdmin = rows.find(r => String(r.get('nip') || '').trim() === nip);
          if (matchedNipAdmin) {
            adminNipFoundInSheet = true;
            if (
              String(matchedNipAdmin.get('isActive')).trim().toLowerCase() === 'true' &&
              verifyPassword(password, matchedNipAdmin.get('password'))
            ) {
              let access = [];
              try {
                access = JSON.parse(matchedNipAdmin.get('access'));
              } catch (e) {}
              user = {
                id: matchedNipAdmin.get('id'),
                nip: String(matchedNipAdmin.get('nip') || '').trim(),
                name: matchedNipAdmin.get('name'),
                role: 'admin',
                group: matchedNipAdmin.get('group'),
                access
              };
            }
          }
        }

        // If not admin, check Users
        if (!user) {
          const userSheet = await getSheet('Users');
          if (userSheet) {
            const rows = await userSheet.getRows();
            const row = rows.find(r =>
              String(r.get('nip') || '').trim() === nip &&
              verifyPassword(password, r.get('password'))
            );
            if (row) {
              user = {
                id: row.get('id'),
                nip: String(row.get('nip') || '').trim(),
                name: row.get('name'),
                role: row.get('role'),
                office: row.get('office'),
                office2: row.get('office2'),
                unit: row.get('unit') || ''
              };
            }
          }
        }

        // Also allow Employees added with DEFAULT_EMPLOYEE_PASSWORD to log in directly
        if (!user) {
          const empSheet = await getSheet('Employees');
          if (empSheet) {
            const rows = await empSheet.getRows();
            const row = rows.find(r =>
              String(r.get('nip') || '').trim() === nip &&
              verifyPassword(password, r.get('password'))
            );
            if (row) {
              user = {
                id: row.get('id'),
                nip: String(row.get('nip') || '').trim(),
                name: row.get('name'),
                role: 'user',
                office: row.get('office'),
                office2: row.get('office2'),
                unit: row.get('unit') || ''
              };
            }
          }
        }
      } catch (error) {
        console.error('Error logging in from spreadsheet:', error);
      }
    }

    // In-memory DB fallback
    if (!user) {
      const memAdmin = db.admins.find(a =>
        String(a.nip || '').trim() === nip &&
        a.isActive &&
        verifyPassword(password, a.password)
      );
      if (memAdmin) {
        user = {
          id: memAdmin.id,
          nip: memAdmin.nip,
          name: memAdmin.name,
          role: 'admin',
          group: memAdmin.group,
          access: memAdmin.access || []
        };
      }
    }

    if (!user) {
      const memUser = db.users.find(u =>
        String(u.nip || '').trim() === nip &&
        verifyPassword(password, u.password)
      );
      if (memUser) {
        user = {
          id: memUser.id,
          nip: memUser.nip,
          name: memUser.name,
          role: memUser.role || 'user',
          office: memUser.office,
          office2: memUser.office2 || '',
          unit: memUser.unit || ''
        };
      }
    }

    if (!user) {
      const memEmp = db.employees.find((e: any) =>
        String(e.nip || '').trim() === nip &&
        verifyPassword(password, e.password)
      );
      if (memEmp) {
        user = {
          id: memEmp.id,
          nip: memEmp.nip,
          name: memEmp.name,
          role: 'user',
          office: memEmp.office,
          office2: memEmp.office2 || '',
          unit: memEmp.unit || ''
        };
      }
    }

    // Direct env admin fallback if not overridden in Admins sheet
    if (!user && !adminNipFoundInSheet) {
      const envAdmin = getEnvInitialAdmin();
      if (envAdmin && envAdmin.nip === nip && verifyPassword(password, envAdmin.password)) {
        user = {
          id: envAdmin.id,
          nip: envAdmin.nip,
          name: envAdmin.name,
          role: 'admin',
          group: envAdmin.group,
          access: envAdmin.access
        };
      }
    }

    if (user) {
      if (user.role !== 'admin') {
        const deviceId = req.body.deviceId;
        if (deviceId && doc) {
          try {
            const deviceSheet = await getOrCreateSheet('DeviceBindings', ['nip', 'deviceId']);
            if (deviceSheet) {
              const rows = await deviceSheet.getRows();
              const existingDeviceRow = rows.find(r => r.get('deviceId') === deviceId);
              if (existingDeviceRow && existingDeviceRow.get('nip') !== nip) {
                return res.status(403).json({ success: false, message: 'Perangkat ini sudah digunakan oleh akun lain. Silahkan hubungi Admin untuk mereset perangkat jika fitur ini bermasalah.' });
              }

              const existingNipRow = rows.find(r => r.get('nip') === nip);
              if (existingNipRow && existingNipRow.get('deviceId') !== deviceId) {
                return res.status(403).json({ success: false, message: 'Akun Anda terdaftar di perangkat lain. Untuk pengguna iOS/iPhone yang baru menginstall ke Layar Utama, layar utama dianggap sebagai perangkat baru. Silahkan minta Admin untuk mereset perangkat Anda di menu Karyawan.' });
              }

              if (!existingDeviceRow && !existingNipRow) {
                await deviceSheet.addRow({ nip, deviceId });
              }
            }
          } catch (error) {
            console.error('Error verifying device binding:', error);
          }
        }
      }
      res.json({ success: true, user });
    } else {
      res.status(401).json({ success: false, message: 'NIP atau Password salah' });
    }
  });

  app.post('/api/change-password', async (req, res) => {
    const { id, role, oldPassword, newPassword } = req.body;
    
    if (!id || !role || !oldPassword || !newPassword) {
      return res.status(400).json({ success: false, message: 'Data tidak lengkap' });
    }

    const hashedNewPassword = hashPassword(newPassword);
    let passwordUpdated = false;
    if (doc) {
      try {
        const sheetName = role === 'admin' ? 'Admins' : 'Users';
        const sheet = await getSheet(sheetName);
        let userNip = null;
        if (sheet) {
          const rows = await sheet.getRows();
          const userRow = rows.find(r => String(r.get('id')) === String(id) && verifyPassword(oldPassword, r.get('password')));
          
          if (userRow) {
            userRow.set('password', hashedNewPassword);
            await userRow.save();
            passwordUpdated = true;
            userNip = userRow.get('nip'); // Capture NIP to sync with Employees
            
            // Sync with employees sheet
            if (role !== 'admin' && userNip) {
              const empSheet = await getSheet('Employees');
              if (empSheet) {
                const empRows = await empSheet.getRows();
                const empRow = empRows.find(r => r.get('nip') === userNip);
                if (empRow) {
                  empRow.set('password', hashedNewPassword);
                  await empRow.save();
                }
              }
            }
          } else if (role !== 'admin') {
            // Check Employees sheet directly if user logged in via Employees fallback
            const empSheet = await getSheet('Employees');
            if (empSheet) {
              const empRows = await empSheet.getRows();
              const empRow = empRows.find(r => String(r.get('id')) === String(id) && verifyPassword(oldPassword, r.get('password')));
              if (empRow) {
                empRow.set('password', hashedNewPassword);
                await empRow.save();
                passwordUpdated = true;
              }
            }
          }
        }
        if (!passwordUpdated) {
          return res.status(400).json({ success: false, message: 'Password lama salah' });
        }
      } catch (error) {
        console.error('Error changing password:', error);
        return res.status(500).json({ success: false, message: 'Terjadi kesalahan sistem' });
      }
    }

    if (!passwordUpdated) {
      const targetList = role === 'admin' ? db.admins : db.users;
      const user = targetList.find(u => String(u.id) === String(id));
      if (user) {
        if (verifyPassword(oldPassword, user.password)) {
          user.password = hashedNewPassword;
          passwordUpdated = true;
          if (role !== 'admin' && user.nip) {
            const emp = db.employees.find(e => e.nip === user.nip);
            if (emp) {
              (emp as any).password = hashedNewPassword;
            }
          }
        } else {
          return res.status(400).json({ success: false, message: 'Password lama salah' });
        }
      } else if (role !== 'admin') {
        const emp = db.employees.find(e => String(e.id) === String(id));
        if (emp && verifyPassword(oldPassword, emp.password)) {
          emp.password = hashedNewPassword;
          passwordUpdated = true;
        } else {
          return res.status(404).json({ success: false, message: 'Pengguna tidak ditemukan' });
        }
      } else {
        return res.status(404).json({ success: false, message: 'Pengguna tidak ditemukan' });
      }
    }

    res.json({ success: true, message: 'Password berhasil diubah' });
  });

  // --- API to Reset Device Binding ---
  app.delete('/api/device-bindings/:nip', async (req, res) => {
    const { nip } = req.params;
    if (doc) {
      try {
        const deviceSheet = await getSheet('DeviceBindings');
        if (deviceSheet) {
          const rows = await deviceSheet.getRows();
          const existingNipRow = rows.find(r => r.get('nip') === nip);
          if (existingNipRow) {
            await existingNipRow.delete();
            return res.json({ success: true, message: 'Binding perangkat berhasil dihapus.' });
          } else {
            return res.status(404).json({ success: false, message: 'Binding perangkat tidak ditemukan.' });
          }
        }
      } catch (error) {
        console.error('Error resetting device binding:', error);
        return res.status(500).json({ success: false, message: 'Terjadi kesalahan pada server.' });
      }
    }
    return res.status(500).json({ success: false, message: 'Spreadsheet tidak terkonfigurasi.' });
  });

  app.post('/api/register', async (req, res) => {
    const { nip, name, email, password, gender, cluster, unit, desa, office2 } = req.body;
    
    // 1. Validate NIP against Employees data
    let isValidEmployee = false;
    if (doc) {
      try {
        const empSheet = await getSheet('Employees');
        if (empSheet) {
          const rows = await empSheet.getRows();
          isValidEmployee = rows.some(r => String(r.get('nip')) === String(nip));
        }
      } catch (error) {
        console.error('Error validating employee NIP:', error);
      }
    }
    
    if (!isValidEmployee) {
      isValidEmployee = db.employees.some(e => e.nip === nip);
    }

    if (!isValidEmployee) {
      return res.status(400).json({ success: false, message: 'NIP tidak terdaftar sebagai karyawan. Hubungi Admin.' });
    }

    // 2. Check if user already exists
    let userExists = false;
    if (doc) {
      try {
        const userSheet = await getOrCreateSheet('Users', ['id', 'nip', 'name', 'email', 'role', 'password', 'gender', 'cluster', 'unit', 'office', 'office2']);
        if (userSheet) {
          const rows = await userSheet.getRows();
          userExists = rows.some(r => String(r.get('nip')) === String(nip));
        }
      } catch (error) {
        console.error('Error checking existing user:', error);
      }
    } else {
      userExists = db.users.some(u => u.nip === nip);
    }

    if (userExists) {
      return res.status(400).json({ success: false, message: 'NIP sudah terdaftar sebagai user' });
    }

    const newUser = {
      id: Date.now().toString(),
      nip,
      name,
      email,
      role: 'user',
      password: hashPassword(password),
      gender,
      cluster,
      unit,
      office: desa,
      office2: office2 || ''
    };

    // Save to Google Spreadsheet if configured
    if (doc) {
      try {
        const sheet = await getOrCreateSheet('Users', ['id', 'nip', 'name', 'email', 'role', 'password', 'gender', 'cluster', 'unit', 'office', 'office2']);
        if (sheet) {
          await sheet.addRow(newUser);
        }
      } catch (error) {
        console.error('Error saving user to spreadsheet:', error);
      }
    } else {
      db.users.push(newUser as any);
    }

    res.json({ success: true, message: 'Pendaftaran berhasil' });
  });

  app.get('/api/time', (req, res) => {
    // Return server time for client synchronization
    // Use Asia/Jakarta explicitly if needed, but returning timestamp is enough
    res.json({ timestamp: Date.now() });
  });

  // --- Attendance API ---
  app.get('/api/attendance', async (req, res) => {
        const { startDate, endDate } = req.query;
    
    let allAttendance: any[] = [];
    if (doc) {
      try {
        allAttendance = await getCachedData('attendance', async () => {
          const sheet = await getOrCreateSheet('Attendance', ['id', 'nip', 'name', 'date', 'time', 'type', 'location', 'status', 'photoUrl', 'shift']);
          if (sheet) {
            const rows = await sheet.getRows();
            return rows.map(row => ({
              id: row.get('id'),
              nip: row.get('nip'),
              name: row.get('name'),
              date: row.get('date'),
              time: row.get('time'),
              type: row.get('type'),
              location: (() => {
                try { return JSON.parse(row.get('location')); }
                catch (e) { return row.get('location'); }
              })(),
              status: row.get('status'),
              photoUrl: row.get('photoUrl') && row.get('photoUrl').startsWith('data:') 
                ? `/api/attendance/${row.get('id')}/photo`
                : (row.get('photoUrl') || ''),
              shift: row.get('shift')
            }));
          }
          return [];
        });
      } catch (error) {
        console.error('Error fetching attendance from spreadsheet:', error);
      }
    } else {
      allAttendance = db.attendance.map((a: any) => ({
        ...a,
        photoUrl: a.photoUrl && typeof a.photoUrl === 'string' && a.photoUrl.startsWith('data:')
          ? `/api/attendance/${a.id}/photo`
          : (a.photoUrl || '')
      }));
    }

    const filterByDateRange = (start: string, end: string) => {
      return allAttendance.filter(a => {
        const aStart = a.date;
        const aEnd = (a.location && typeof a.location === 'object' && a.location.endDate) ? a.location.endDate : a.date;
        return aStart <= end && aEnd >= start;
      });
    };

    let filteredAttendance = allAttendance;
    if (startDate && endDate) {
      filteredAttendance = filterByDateRange(startDate as string, endDate as string);
    } else {
      // Default to last month and current month if no range given 
      const today = new Date();
      const prevMonthObj = new Date(today.getFullYear(), today.getMonth() - 1, 1);
      const firstDay = `${prevMonthObj.getFullYear()}-${String(prevMonthObj.getMonth() + 1).padStart(2, '0')}-01`;
      
      const nextMonthObj = new Date(today.getFullYear(), today.getMonth() + 1, 0);
      const nextMonthEnd = `${nextMonthObj.getFullYear()}-${String(nextMonthObj.getMonth() + 1).padStart(2, '0')}-${String(nextMonthObj.getDate()).padStart(2, '0')}`;
      filteredAttendance = filterByDateRange(firstDay, nextMonthEnd);
    }

    return res.json(filteredAttendance);
  });


  app.get('/api/attendance/:id/photo', async (req, res) => {
    try {
      let photoUrl = '';
      if (doc) {
        const sheet = await getOrCreateSheet('Attendance', ['id', 'nip', 'name', 'date', 'time', 'type', 'location', 'status', 'photoUrl', 'shift']);
        if (!sheet) return res.status(500).send('Database unavailable');
        
        const rows = await sheet.getRows();
        const targetRow = rows.find(row => String(row.get('id')) === String(req.params.id));
        if (!targetRow) return res.status(404).send('Not found');
        photoUrl = targetRow.get('photoUrl') || '';
      } else {
        const target = db.attendance.find((a: any) => String(a.id) === String(req.params.id));
        if (!target) return res.status(404).send('Not found');
        photoUrl = target.photoUrl || '';
      }

      if (!photoUrl || !photoUrl.startsWith('data:')) {
        return res.status(404).send('No attachment for this record');
      }
      
      const matches = photoUrl.match(/^data:([^;]+);base64,(.+)$/);
      if (!matches || matches.length !== 3) {
         return res.status(400).send('Invalid attachment data');
      }
      
      const mimeType = matches[1];
      const buffer = Buffer.from(matches[2], 'base64');
      
      res.set('Content-Type', mimeType);
      res.send(buffer);
    } catch (e) {
      console.error(e);
      res.status(500).send('Internal error');
    }
  });

  app.post('/api/attendance', async (req, res) => {
    const attendanceData = req.body;
    // attendanceData: { nip, name, date, time, type, location, status, photoUrl }
    
    // Prevent overriding timezone from client. Enforce Server Time (Asia/Jakarta)
    if (attendanceData.type === 'in' || attendanceData.type === 'out') {
      const now = new Date();
      
      const timeFormatter = new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit', hour12: false });
      let serverTimeStr = timeFormatter.format(now).replace('.', ':');
      attendanceData.time = serverTimeStr;

      if (attendanceData.type === 'in') {
        const dateFormatter = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit' });
        const parts = dateFormatter.formatToParts(now);
        const year = parts.find(p => p.type === 'year')?.value;
        const month = parts.find(p => p.type === 'month')?.value;
        const day = parts.find(p => p.type === 'day')?.value;
        attendanceData.date = `${year}-${month}-${day}`;
      }
    }

    const newId = Date.now().toString();

    if (doc) {
      try {
        const sheet = await getOrCreateSheet('Attendance', ['id', 'nip', 'name', 'date', 'time', 'type', 'location', 'status', 'photoUrl', 'shift']);
        if (sheet) {
          // Google Sheets cell limit is 50,000 characters.
          // Base64 images can easily exceed this.
          let photoUrlToSave = attendanceData.photoUrl || '';
          if (photoUrlToSave.length > 49000) {
             // If it's too large, we can't save the full image in a single cell.
             // Ideally, save to cloud storage and store URL. For now, truncate or store a placeholder.
             photoUrlToSave = 'Image too large to save in spreadsheet';
             console.warn('Attendance photoUrl exceeded 50000 characters, replacing with placeholder.');
          }

          await sheet.addRow({
            id: newId,
            ...attendanceData,
            photoUrl: photoUrlToSave,
            location: typeof attendanceData.location === 'object' ? JSON.stringify(attendanceData.location) : attendanceData.location
          });
          delete cache['attendance'];
        }
      } catch (error) {
        console.error('Error saving attendance to spreadsheet:', error);
        return res.status(500).json({ success: false, message: 'Gagal menyimpan absensi ke spreadsheet. Mungkin ukuran foto terlalu besar.' });
      }
    } else {
      db.attendance.push({ id: newId, ...attendanceData } as any);
    }

    res.json({ success: true, id: newId, message: 'Absensi berhasil dicatat' });
  });

  app.post('/api/attendance/bulk', async (req, res) => {
    const { records } = req.body;
    if (!Array.isArray(records) || records.length === 0) {
      return res.json({ success: true, message: 'No records to add' });
    }
    
    if (doc) {
      try {
        const sheet = await getOrCreateSheet('Attendance', ['id', 'nip', 'name', 'date', 'time', 'type', 'location', 'status', 'photoUrl', 'shift']);
        if (sheet) {
          const rowsToAdd = records.map((attendanceData: any, index: number) => ({
            id: (Date.now() + index).toString(),
            ...attendanceData,
            photoUrl: attendanceData.photoUrl || '',
            location: typeof attendanceData.location === 'object' ? JSON.stringify(attendanceData.location) : attendanceData.location
          }));
          await sheet.addRows(rowsToAdd);
          delete cache['attendance'];
        }
      } catch (error) {
        console.error('Error saving bulk attendance:', error);
        return res.status(500).json({ success: false, message: 'Gagal menyimpan bulk absensi.' });
      }
    } else {
      records.forEach((rec: any, i: number) => {
        db.attendance.push({ id: (Date.now() + i).toString(), ...rec } as any);
      });
    }

    res.json({ success: true, message: 'Bulk absensi berhasil dicatat' });
  });

  app.post('/api/attendance/auto-checkout-check', async (req, res) => {
    if (!doc) return res.json({ success: true, fixedCount: 0 });

    try {
      // Get necessary data
      const [attSheet, empSheet, shiftSheet] = await Promise.all([
        getOrCreateSheet('Attendance', ['id', 'nip', 'name', 'date', 'time', 'type', 'location', 'status', 'photoUrl', 'shift']),
        getOrCreateSheet('Employees', ['id', 'name', 'nip', 'office', 'office2', 'email', 'gender', 'cluster', 'unit', 'password', 'photoUrl', 'photoUploadCount']),
        getOrCreateSheet('Shifts', ['id', 'name', 'startTime', 'endTime', 'fridayEndTime', 'saturdayEndTime', 'checkInBeforeMinutes', 'checkInAfterMinutes', 'checkOutBeforeMinutes', 'checkOutAfterMinutes', 'crossesMidnight', 'isActive', 'unit', 'isOffSunday', 'isOffHoliday'])
      ]);

      if (!attSheet || !empSheet || !shiftSheet) return res.json({ success: false });

      const [attRows, empRows, shiftRows] = await Promise.all([
        attSheet.getRows(),
        empSheet.getRows(),
        shiftSheet.getRows()
      ]);

      const attendance = attRows.map(r => ({
        nip: r.get('nip'), name: r.get('name'), date: r.get('date'),
        time: r.get('time'), type: r.get('type'), location: r.get('location'),
        status: r.get('status'), shift: r.get('shift') || ''
      }));

      const employees = empRows.map(r => ({ nip: r.get('nip'), unit: r.get('unit') }));
      const shifts = shiftRows.map(r => ({
        name: r.get('name'), startTime: r.get('startTime'), endTime: r.get('endTime'),
        fridayEndTime: r.get('fridayEndTime') || '', saturdayEndTime: r.get('saturdayEndTime') || '',
        checkOutAfterMinutes: parseInt(r.get('checkOutAfterMinutes') || '120'),
        crossesMidnight: String(r.get('crossesMidnight')).toLowerCase() === 'true',
        isActive: String(r.get('isActive')).toLowerCase() === 'true',
        unit: r.get('unit') || ''
      }));

      // Find 'in' records without 'out' records
      const inRecords = attendance.filter(a => a.type === 'in');
      const outRecords = attendance.filter(a => a.type === 'out');
      const now = new Date();
      
      const missingOuts = [];

      for (const inRec of inRecords) {
        if (inRec.status === 'Ditolak') continue;
        if (outRecords.some(o => o.nip === inRec.nip && o.date === inRec.date)) continue;

        // Determine this record's shift
        let targetShift = shifts.find(s => s.name === inRec.shift);
        if (!targetShift) {
          const empUnit = employees.find(e => e.nip === inRec.nip)?.unit || '';
          const activeShifts = shifts.filter(s => s.isActive);
          const specificShifts = activeShifts.filter(s => s.unit && s.unit === empUnit);
          // Simplified fallback: pick first matching shift or first overall
          targetShift = specificShifts[0] || activeShifts.filter(s => !s.unit || s.unit === 'none' || s.unit === '')[0] || shifts[0];
        }

        if (!targetShift) continue;

        // Determine correct end time based on day of week
        const recDateObj = new Date(inRec.date);
        const isFriday = recDateObj.getDay() === 5;
        const isSaturday = recDateObj.getDay() === 6;
        let endTimeStr = targetShift.endTime;
        if (isFriday && targetShift.fridayEndTime) endTimeStr = targetShift.fridayEndTime;
        if (isSaturday && targetShift.saturdayEndTime) endTimeStr = targetShift.saturdayEndTime;

        if (!endTimeStr) continue;

        // Construct absolute end time limit
        const [endHr, endMin] = endTimeStr.split(':').map(Number);
        const endDateTime = new Date(inRec.date);
        endDateTime.setHours(endHr, endMin, 0, 0);

        if (targetShift.crossesMidnight) {
          endDateTime.setDate(endDateTime.getDate() + 1);
        }

        // Add tolerance
        endDateTime.setMinutes(endDateTime.getMinutes() + targetShift.checkOutAfterMinutes);

        // If 'now' is past the maximum allowed checkout time, auto-checkout
        if (now > endDateTime) {
          const autoCheckoutHour = (endHr - 1 + 24) % 24;
          const autoCheckoutTimeStr = `${autoCheckoutHour.toString().padStart(2, '0')}:${endMin.toString().padStart(2, '0')}`;

          missingOuts.push({
            id: (Date.now() + missingOuts.length).toString(),
            nip: inRec.nip,
            name: inRec.name,
            date: inRec.date,
            time: autoCheckoutTimeStr,
            type: 'out',
            location: inRec.location,
            status: 'Hadir (Pulang Cepat)',
            photoUrl: '', // Auto checkout has no photo
            shift: targetShift.name
          });
        }
      }

      if (missingOuts.length > 0) {
        await attSheet.addRows(missingOuts);
        delete cache['attendance'];
        return res.json({ success: true, fixedCount: missingOuts.length });
      }

      return res.json({ success: true, fixedCount: 0 });

    } catch (error) {
      console.error('Error auto-checkout:', error);
      return res.status(500).json({ success: false, message: 'Gagal auto-checkout' });
    }
  });
  
  app.put('/api/attendance/:id', async (req, res) => {
    const { id } = req.params;
    const { status } = req.body;
    if (doc) {
      try {
        const sheet = await getSheet('Attendance');
        if (sheet) {
          const rows = await sheet.getRows();
          const rowToUpdate = rows.find(r => String(r.get('id')) === String(id));
          if (rowToUpdate) {
            rowToUpdate.set('status', status);
            await rowToUpdate.save();
            delete cache['attendance'];
            return res.json({ success: true, message: 'Status berhasil diperbarui' });
          } else {
            return res.status(404).json({ success: false, message: 'Absensi tidak ditemukan' });
          }
        }
      } catch (error) {
        console.error('Error updating attendance status:', error);
        return res.status(500).json({ success: false, message: 'Terjadi kesalahan' });
      }
    }
    
    // In-memory fallback
    const record = db.attendance.find((a: any) => String(a.id) === String(id));
    if (record) {
      record.status = status;
      return res.json({ success: true, message: 'Status berhasil diperbarui' });
    }
    return res.status(404).json({ success: false, message: 'Absensi tidak ditemukan' });
  });

  app.post('/api/forgot-password', async (req, res) => {
    const { email } = req.body;
    let foundUser = null;
    let userType = '';

    if (doc) {
      try {
        // Check Admins
        const adminSheet = await getSheet('Admins');
        if (adminSheet) {
          const rows = await adminSheet.getRows();
          const admin = rows.find(r => r.get('email') === email);
          if (admin) {
            foundUser = { id: admin.get('id'), name: admin.get('name'), email: admin.get('email') };
            userType = 'admin';
          }
        }

        // Check Employees if not found
        if (!foundUser) {
          const empSheet = await getSheet('Employees');
          if (empSheet) {
            const rows = await empSheet.getRows();
            const emp = rows.find(r => r.get('email') === email);
            if (emp) {
              foundUser = { id: emp.get('id'), name: emp.get('name'), email: emp.get('email') };
              userType = 'employee';
            }
          }
        }
        
        // Check Users if not found
        if (!foundUser) {
          const userSheet = await getSheet('Users');
          if (userSheet) {
            const rows = await userSheet.getRows();
            const user = rows.find(r => r.get('email') === email);
            if (user) {
              foundUser = { id: user.get('id'), name: user.get('name'), email: user.get('email') };
              userType = 'user';
            }
          }
        }
      } catch (error) {
        console.error('Error checking email in spreadsheet:', error);
      }
    }

    if (!foundUser) {
      const admin = db.admins.find(a => a.email === email);
      if (admin) {
        foundUser = admin;
        userType = 'admin';
      } else {
        const user = db.users.find(u => u.email === email);
        if (user) {
          foundUser = user;
          userType = 'user';
        } else {
          const emp = db.employees.find(e => e.email === email);
          if (emp) {
            foundUser = emp;
            userType = 'employee';
          }
        }
      }
    }

    if (!foundUser) {
      // Return success anyway to prevent email enumeration
      return res.json({ success: true, message: 'Jika email terdaftar, tautan reset telah dikirim.' });
    }

    // Generate a simple token (in a real app, use a secure random token and save it to DB with expiration)
    const token = Buffer.from(`${foundUser.id}:${userType}:${Date.now()}`).toString('base64');
    
    // Save token to spreadsheet
    if (doc) {
      try {
        const resetSheet = await getOrCreateSheet('PasswordResets', ['token', 'userId', 'userType', 'expiresAt']);
        if (resetSheet) {
          await resetSheet.addRow({
            token,
            userId: foundUser.id,
            userType,
            expiresAt: Date.now() + 3600000 // 1 hour
          });
        }
      } catch (error) {
        console.error('Error saving reset token:', error);
      }
    }

    const resetLink = `${process.env.APP_URL || 'http://localhost:3000'}/reset-password?token=${token}`;

    if (resend) {
      try {
        await resend.emails.send({
          from: 'Si Abon Megilan <noreplay@siabonmegilan.qzz.io>',
          to: foundUser.email,
          subject: 'Reset Password - Si Abon Megilan',
          html: `<p>Halo ${foundUser.name},</p><p>Klik tautan berikut untuk mereset password Anda:</p><p><a href="${resetLink}">${resetLink}</a></p><p>Tautan ini akan kedaluwarsa dalam 1 jam.</p>`,
        });
      } catch (error) {
        console.error('Error sending email via Resend:', error);
        return res.status(500).json({ success: false, message: 'Gagal mengirim email. Pastikan API Key Resend valid.' });
      }
    } else {
      console.log(`[MOCK EMAIL] To: ${foundUser.email}, Subject: Reset Password, Link: ${resetLink}`);
      // For testing without Resend API key, we return the link in the response (only in dev!)
      return res.json({ success: true, message: 'Email reset password telah dikirim (Mock Mode)', mockLink: resetLink });
    }

    res.json({ success: true, message: 'Email reset password telah dikirim' });
  });

  app.post('/api/reset-password', async (req, res) => {
    const { token, newPassword } = req.body;
    
    if (!token || !newPassword) {
      return res.status(400).json({ success: false, message: 'Token dan password baru wajib diisi' });
    }

    let userId = '';
    let userType = '';
    let isValidToken = false;

    if (doc) {
      try {
        const resetSheet = await getSheet('PasswordResets');
        if (resetSheet) {
          const rows = await resetSheet.getRows();
          const tokenRow = rows.find(r => r.get('token') === token);
          
          if (tokenRow) {
            const expiresAt = parseInt(tokenRow.get('expiresAt'));
            if (Date.now() > expiresAt) {
              return res.status(400).json({ success: false, message: 'Token reset password telah kedaluwarsa' });
            }
            userId = tokenRow.get('userId');
            userType = tokenRow.get('userType');
            isValidToken = true;
            
            // Delete used token
            await tokenRow.delete();
          }
        }
      } catch (error) {
        console.error('Error verifying token:', error);
      }
    }

    // Fallback to decoding token if not using spreadsheet (for mock DB)
    if (!isValidToken) {
      try {
        const decoded = Buffer.from(token, 'base64').toString('utf-8');
        const parts = decoded.split(':');
        if (parts.length === 3) {
          userId = parts[0];
          userType = parts[1];
          const timestamp = parseInt(parts[2]);
          if (Date.now() - timestamp < 3600000) {
            isValidToken = true;
          } else {
            return res.status(400).json({ success: false, message: 'Token reset password telah kedaluwarsa' });
          }
        }
      } catch (e) {
        return res.status(400).json({ success: false, message: 'Token tidak valid' });
      }
    }

    if (!isValidToken) {
      return res.status(400).json({ success: false, message: 'Token tidak valid' });
    }

    // Update password
    const hashedNewPassword = hashPassword(newPassword);
    let passwordUpdated = false;
    if (doc) {
      try {
        let sheetName = '';
        if (userType === 'admin') sheetName = 'Admins';
        else if (userType === 'employee') sheetName = 'Employees';
        else if (userType === 'user') sheetName = 'Users';

        if (sheetName) {
          const sheet = await getSheet(sheetName);
          if (sheet) {
            const rows = await sheet.getRows();
            const userRow = rows.find(r => r.get('id') === userId);
            if (userRow) {
              userRow.set('password', hashedNewPassword);
              await userRow.save();
              passwordUpdated = true;
              
              if (userType === 'user') {
                const userNip = userRow.get('nip');
                if (userNip) {
                  const empSheet = await getSheet('Employees');
                  if (empSheet) {
                    const empRows = await empSheet.getRows();
                    const empRow = empRows.find(r => r.get('nip') === userNip);
                    if (empRow) {
                      empRow.set('password', hashedNewPassword);
                      await empRow.save();
                    }
                  }
                }
              }
                 
              // Clear cache
              if (sheetName === 'Admins') delete cache['admins'];
              if (sheetName === 'Employees') delete cache['employees'];
            }
          }
        }
      } catch (error) {
        console.error('Error updating password:', error);
        return res.status(500).json({ success: false, message: 'Gagal memperbarui password' });
      }
    }

    if (!passwordUpdated) {
      // Update in-memory DB
      if (userType === 'admin') {
        const admin = db.admins.find(a => String(a.id) === String(userId));
        if (admin) {
          admin.password = hashedNewPassword;
          passwordUpdated = true;
        }
      } else if (userType === 'user') {
        const user = db.users.find(u => u.id.toString() === userId);
        if (user) {
          user.password = hashedNewPassword;
          passwordUpdated = true;
        }
      } else if (userType === 'employee') {
        const emp = db.employees.find(e => e.id === userId);
        if (emp) {
          (emp as any).password = hashedNewPassword;
          passwordUpdated = true;
        }
      }
    }

    if (passwordUpdated) {
      res.json({ success: true, message: 'Password berhasil diperbarui' });
    } else {
      res.status(404).json({ success: false, message: 'Pengguna tidak ditemukan' });
    }
  });

  app.get('/api/users', (req, res) => {
    res.json(db.users.map(u => ({ id: u.id, nip: u.nip, name: u.name, role: u.role })));
  });

  // --- Locations API ---
  app.get('/api/locations', async (req, res) => {
    if (doc) {
      try {
        const locations = await getCachedData('locations', async () => {
          const sheet = await getOrCreateSheet('Locations', ['id', 'name', 'desa', 'kecamatan', 'kabupaten', 'coordinates', 'radius']);
          if (sheet) {
            const rows = await sheet.getRows();
            return rows.map(row => ({
              id: row.get('id'),
              desa: row.get('desa') || row.get('name') || '',
              kecamatan: row.get('kecamatan') || '',
              kabupaten: row.get('kabupaten') || '',
              coordinates: row.get('coordinates'),
              radius: row.get('radius') || 250
            }));
          }
          return [];
        });
        return res.json(locations);
      } catch (error) {
        console.error('Error fetching locations from spreadsheet:', error);
      }
    }
    res.json([
      { id: "1", desa: "Kantor Induk", kecamatan: "", kabupaten: "", coordinates: "-7.1234, 112.1234", radius: 250 },
      { id: "2", desa: "Pustu A", kecamatan: "", kabupaten: "", coordinates: "-7.1235, 112.1235", radius: 250 }
    ]);
  });

  app.post('/api/locations', async (req, res) => {
    const location = req.body;
    if (doc) {
      try {
        const sheet = await getOrCreateSheet('Locations', ['id', 'name', 'desa', 'kecamatan', 'kabupaten', 'coordinates', 'radius']);
        if (sheet) {
          await sheet.addRow({
            id: Date.now().toString(),
            name: location.desa || '',
            desa: location.desa || '',
            kecamatan: location.kecamatan || '',
            kabupaten: location.kabupaten || '',
            coordinates: location.coordinates || '',
            radius: location.radius || 250
          });
          delete cache['locations'];
        }
      } catch (error) {
        console.error('Error saving location to spreadsheet:', error);
      }
    }
    res.json({ success: true, message: 'Lokasi berhasil ditambahkan' });
  });

  app.delete('/api/locations/:id', async (req, res) => {
    const { id } = req.params;
    if (doc) {
      try {
        const sheet = await getSheet('Locations');
        if (sheet) {
          const rows = await sheet.getRows();
          const rowToDelete = rows.find(r => String(r.get('id')) === String(id));
          if (rowToDelete) {
            await rowToDelete.delete();
            delete cache['locations'];
          }
        }
      } catch (error) {
        console.error('Error deleting location from spreadsheet:', error);
      }
    }
    res.json({ success: true, message: 'Lokasi berhasil dihapus' });
  });

// --- Units API ---
  app.get('/api/units', async (req, res) => {
    if (doc) {
      try {
        const units = await getCachedData('units', async () => {
          const sheet = await getOrCreateSheet('Units', ['id', 'name']);
          if (sheet) {
            const rows = await sheet.getRows();
            return rows.map(row => ({
              id: row.get('id'),
              name: row.get('name')
            }));
          }
          return [];
        });
        return res.json(units);
      } catch (error) {
        console.error('Error fetching units:', error);
      }
    }
    res.json((db as any).units || []);
  });

  app.post('/api/units', async (req, res) => {
    const unit = req.body;
    if (doc) {
      try {
        const sheet = await getOrCreateSheet('Units', ['id', 'name']);
        if (sheet) {
          if (unit.id) {
            const rows = await sheet.getRows();
            const existingRow = rows.find(r => r.get('id') === unit.id);
            if (existingRow) {
              existingRow.set('name', unit.name || '');
              await existingRow.save();
            } else {
              await sheet.addRow(unit);
            }
          } else {
            unit.id = Date.now().toString();
            await sheet.addRow(unit);
          }
          delete cache['units'];
        }
      } catch (error) {
        console.error('Error saving unit:', error);
      }
    } else {
      unit.id = unit.id || Date.now().toString();
      if (!(db as any).units) (db as any).units = [];
      const index = (db as any).units.findIndex((u: any) => u.id === unit.id);
      if (index >= 0) (db as any).units[index] = unit;
      else (db as any).units.push(unit);
    }
    res.json({ success: true, message: 'Unit berhasil disimpan' });
  });

  app.delete('/api/units/:id', async (req, res) => {
    const { id } = req.params;
    if (doc) {
      try {
        const sheet = await getSheet('Units');
        if (sheet) {
          const rows = await sheet.getRows();
          const rowToDelete = rows.find(r => String(r.get('id')) === String(id));
          if (rowToDelete) {
            await rowToDelete.delete();
            delete cache['units'];
          }
        }
      } catch (error) {
        console.error('Error deleting unit:', error);
      }
    } else {
       if ((db as any).units) (db as any).units = (db as any).units.filter((u: any) => u.id !== id);
    }
    res.json({ success: true, message: 'Unit berhasil dihapus' });
  });

  // --- Shifts API ---
  app.get('/api/shifts', async (req, res) => {
    if (doc) {
      try {
        const shifts = await getCachedData('shifts', async () => {
          const sheet = await getOrCreateSheet('Shifts', ['id', 'name', 'startTime', 'endTime', 'fridayEndTime', 'saturdayEndTime', 'checkInBeforeMinutes', 'checkInAfterMinutes', 'checkOutBeforeMinutes', 'checkOutAfterMinutes', 'crossesMidnight', 'isActive', 'unit', 'isOffSunday', 'isOffHoliday']);
          if (sheet) {
            const rows = await sheet.getRows();
            return rows.map(row => ({
              id: row.get('id'),
              name: row.get('name'),
              startTime: row.get('startTime'),
              endTime: row.get('endTime'),
              fridayEndTime: row.get('fridayEndTime') || '',
              saturdayEndTime: row.get('saturdayEndTime') || '',
              checkInBeforeMinutes: parseInt(row.get('checkInBeforeMinutes') || '60'),
              checkInAfterMinutes: parseInt(row.get('checkInAfterMinutes') || '15'),
              checkOutBeforeMinutes: parseInt(row.get('checkOutBeforeMinutes') || '10'),
              checkOutAfterMinutes: parseInt(row.get('checkOutAfterMinutes') || '120'),
              crossesMidnight: String(row.get('crossesMidnight')).toLowerCase() === 'true',
              isActive: String(row.get('isActive')).toLowerCase() === 'true',
              unit: row.get('unit') || '',
              isOffSunday: String(row.get('isOffSunday')).toLowerCase() === 'true',
              isOffHoliday: String(row.get('isOffHoliday')).toLowerCase() === 'true'
            }));
          }
          return [];
        });
        return res.json(shifts);
      } catch (error) {
        console.error('Error fetching shifts from spreadsheet:', error);
      }
    }
    res.json([
      { id: "1", name: "Pagi", startTime: "08:00", endTime: "16:00", fridayEndTime: "10:50", saturdayEndTime: "12:30", checkInBeforeMinutes: 60, checkInAfterMinutes: 15, checkOutBeforeMinutes: 10, checkOutAfterMinutes: 120, crossesMidnight: false, isActive: true, unit: "" },
      { id: "2", name: "Malam", startTime: "20:00", endTime: "04:00", fridayEndTime: "", saturdayEndTime: "", checkInBeforeMinutes: 60, checkInAfterMinutes: 15, checkOutBeforeMinutes: 10, checkOutAfterMinutes: 120, crossesMidnight: true, isActive: true, unit: "" }
    ]);
  });

  app.post('/api/shifts', async (req, res) => {
    const shift = req.body;
    if (doc) {
      try {
        const sheet = await getOrCreateSheet('Shifts', ['id', 'name', 'startTime', 'endTime', 'fridayEndTime', 'saturdayEndTime', 'checkInBeforeMinutes', 'checkInAfterMinutes', 'checkOutBeforeMinutes', 'checkOutAfterMinutes', 'crossesMidnight', 'isActive', 'unit', 'isOffSunday', 'isOffHoliday']);
        if (sheet) {
          await sheet.addRow({
            ...shift,
            checkInBeforeMinutes: (shift.checkInBeforeMinutes || 60).toString(),
            checkInAfterMinutes: (shift.checkInAfterMinutes || 15).toString(),
            checkOutBeforeMinutes: (shift.checkOutBeforeMinutes || 10).toString(),
            checkOutAfterMinutes: (shift.checkOutAfterMinutes || 120).toString(),
            crossesMidnight: shift.crossesMidnight.toString(),
            isActive: shift.isActive.toString(),
            unit: shift.unit || '',
            isOffSunday: (shift.isOffSunday || false).toString(),
            isOffHoliday: (shift.isOffHoliday || false).toString()
          });
          delete cache['shifts'];
        }
      } catch (error) {
        console.error('Error saving shift to spreadsheet:', error);
      }
    }
    res.json({ success: true, message: 'Shift berhasil ditambahkan' });
  });

  app.delete('/api/shifts/:id', async (req, res) => {
    const { id } = req.params;
    if (doc) {
      try {
        const sheet = await getSheet('Shifts');
        if (sheet) {
          const rows = await sheet.getRows();
          const rowToDelete = rows.find(r => r.get('id') === id);
          if (rowToDelete) {
            await rowToDelete.delete();
            delete cache['shifts'];
          }
        }
      } catch (error) {
        console.error('Error deleting shift from spreadsheet:', error);
      }
    }
    res.json({ success: true, message: 'Shift berhasil dihapus' });
  });

  app.put('/api/shifts/:id', async (req, res) => {
    const { id } = req.params;
    const shift = req.body;
    if (doc) {
      try {
        const sheet = await getSheet('Shifts');
        if (sheet) {
          const rows = await sheet.getRows();
          const rowToUpdate = rows.find(r => String(r.get('id')) === String(id));
          if (rowToUpdate) {
            rowToUpdate.set('name', shift.name);
            rowToUpdate.set('startTime', shift.startTime);
            rowToUpdate.set('endTime', shift.endTime);
            rowToUpdate.set('fridayEndTime', shift.fridayEndTime || '');
            rowToUpdate.set('saturdayEndTime', shift.saturdayEndTime || '');
            rowToUpdate.set('checkInBeforeMinutes', (shift.checkInBeforeMinutes || 60).toString());
            rowToUpdate.set('checkInAfterMinutes', (shift.checkInAfterMinutes || 15).toString());
            rowToUpdate.set('checkOutBeforeMinutes', (shift.checkOutBeforeMinutes || 10).toString());
            rowToUpdate.set('checkOutAfterMinutes', (shift.checkOutAfterMinutes || 120).toString());
            rowToUpdate.set('crossesMidnight', shift.crossesMidnight.toString());
            rowToUpdate.set('isActive', shift.isActive.toString());
            rowToUpdate.set('unit', shift.unit || '');
            rowToUpdate.set('isOffSunday', (shift.isOffSunday || false).toString());
            rowToUpdate.set('isOffHoliday', (shift.isOffHoliday || false).toString());
            await rowToUpdate.save();
            delete cache['shifts'];
          }
        }
      } catch (error) {
        console.error('Error updating shift in spreadsheet:', error);
        return res.status(500).json({ success: false, message: 'Gagal memperbarui shift di spreadsheet' });
      }
    }
    res.json({ success: true, message: 'Shift berhasil diperbarui' });
  });

  // --- Announcements API ---
  app.get('/api/announcements', async (req, res) => {
    if (doc) {
      try {
        const announcements = await getCachedData('announcements', async () => {
          const sheet = await getOrCreateSheet('Announcements', ['id', 'title', 'content', 'date', 'expiryDate', 'isActive']);
          if (sheet) {
            const rows = await sheet.getRows();
            return rows.map(row => ({
              id: row.get('id'),
              title: row.get('title'),
              content: row.get('content'),
              date: row.get('date'),
              expiryDate: row.get('expiryDate'),
              isActive: String(row.get('isActive')).toLowerCase() === 'true'
            }));
          }
          return [];
        });
        return res.json(announcements);
      } catch (error) {
        console.error('Error fetching announcements from spreadsheet:', error);
      }
    }
    res.json([]);
  });

  app.post('/api/announcements', async (req, res) => {
    const announcement = req.body;
    if (doc) {
      try {
        const sheet = await getOrCreateSheet('Announcements', ['id', 'title', 'content', 'date', 'expiryDate', 'isActive']);
        if (sheet) {
          await sheet.addRow({
            ...announcement,
            isActive: announcement.isActive.toString(),
            date: announcement.date || new Date().toISOString().split('T')[0]
          });
          delete cache['announcements'];
        }
      } catch (error) {
        console.error('Error saving announcement to spreadsheet:', error);
        return res.status(500).json({ success: false, message: 'Gagal menyimpan pengumuman' });
      }
    }
    res.json({ success: true, message: 'Pengumuman berhasil ditambahkan' });
  });

  app.put('/api/announcements/:id', async (req, res) => {
    const { id } = req.params;
    const { isActive } = req.body;
    if (doc) {
      try {
        const sheet = await getSheet('Announcements');
        if (sheet) {
          const rows = await sheet.getRows();
          const rowToUpdate = rows.find(r => r.get('id') === id);
          if (rowToUpdate) {
            rowToUpdate.set('isActive', isActive.toString());
            await rowToUpdate.save();
            delete cache['announcements'];
          }
        }
      } catch (error) {
        console.error('Error updating announcement:', error);
        return res.status(500).json({ success: false, message: 'Gagal update pengumuman' });
      }
    }
    res.json({ success: true, message: 'Pengumuman diupdate' });
  });

  app.delete('/api/announcements/:id', async (req, res) => {
    const { id } = req.params;
    if (doc) {
      try {
        const sheet = await getSheet('Announcements');
        if (sheet) {
          const rows = await sheet.getRows();
          const rowToDelete = rows.find(r => r.get('id') === id);
          if (rowToDelete) {
            await rowToDelete.delete();
            delete cache['announcements'];
          }
        }
      } catch (error) {
        console.error('Error deleting announcement:', error);
        return res.status(500).json({ success: false, message: 'Gagal menghapus pengumuman' });
      }
    }
    res.json({ success: true, message: 'Pengumuman dihapus' });
  });

  // --- Holidays API ---
  app.get('/api/holidays', async (req, res) => {
    if (doc) {
      try {
        const items = await getCachedData('holidays', async () => {
          const sheet = await getOrCreateSheet('Holidays', ['id', 'date', 'name']);
          if (sheet) {
            const rows = await sheet.getRows();
            return rows.map(row => ({
              id: row.get('id'),
              date: row.get('date'),
              name: row.get('name')
            }));
          }
          return [];
        });
        return res.json(items);
      } catch (error) {
        console.error('Error fetching from spreadsheet:', error);
      }
    }
    res.json([]);
  });

  app.post('/api/holidays', async (req, res) => {
    const item = req.body;
    if (doc) {
      try {
        const sheet = await getOrCreateSheet('Holidays', ['id', 'date', 'name']);
        if (sheet) {
          await sheet.addRow({
            id: item.id || Date.now().toString(),
            date: item.date,
            name: item.name
          });
          delete cache['holidays'];
          return res.json({ success: true, message: 'Added successfully' });
        }
      } catch (error) {
        console.error('Error adding to spreadsheet:', error);
        return res.status(500).json({ success: false, message: 'Failed to add item' });
      }
    }
    res.json({ success: false, message: 'No connection' });
  });

  app.delete('/api/holidays/:id', async (req, res) => {
    const { id } = req.params;
    if (doc) {
      try {
        const sheet = await getSheet('Holidays');
        if (sheet) {
          const rows = await sheet.getRows();
          const rowToDelete = rows.find(r => r.get('id') === id);
          if (rowToDelete) {
            await rowToDelete.delete();
            delete cache['holidays'];
            return res.json({ success: true });
          } else {
            return res.status(404).json({ success: false });
          }
        }
      } catch (error) {
        return res.status(500).json({ success: false });
      }
    }
    res.json({ success: false });
  });

  // --- Settings API ---
  app.get('/api/settings', async (req, res) => {
    if (doc) {
      try {
        const settingsPayload = await getCachedData('settings', async () => {
          const sheet = await getOrCreateSheet('Settings', ['key', 'value']);
          if (sheet) {
            const rows = await sheet.getRows();
            const settings: any = {};
            rows.forEach(row => {
              try {
                settings[row.get('key')] = JSON.parse(row.get('value'));
              } catch (e) {
                settings[row.get('key')] = row.get('value');
              }
            });
            return settings;
          }
          return {};
        });
        if (Object.keys(settingsPayload).length > 0) {
          return res.json(settingsPayload);
        }
      } catch (error) {
        console.error('Error fetching settings from spreadsheet:', error);
      }
    }
    res.json(db.settings);
  });

  app.post('/api/settings', async (req, res) => {
    const { key, value } = req.body;
    db.settings = { ...db.settings, [key]: value };
    
    if (doc) {
      try {
        const sheet = await getOrCreateSheet('Settings', ['key', 'value']);
        if (sheet) {
          const rows = await sheet.getRows();
          const existingRow = rows.find(r => r.get('key') === key);
          
          // Google Sheets cell limit is 50,000 characters.
          // If value is a large object (like generalSettings with appLogo), we might need to handle it carefully.
          // For now, we stringify it. If it fails, we catch the error.
          const stringifiedValue = JSON.stringify(value);
          
          if (existingRow) {
            existingRow.set('value', stringifiedValue);
            await existingRow.save();
          } else {
            await sheet.addRow({ key, value: stringifiedValue });
          }
          delete cache['settings'];
        }
      } catch (error) {
        console.error('Error saving settings to spreadsheet:', error);
        return res.status(500).json({ success: false, message: 'Gagal menyimpan ke spreadsheet. Mungkin ukuran data terlalu besar (misal: gambar logo).' });
      }
    }
    res.json({ success: true, message: 'Pengaturan berhasil disimpan' });
  });

  // --- Activity Schedules (Senam & Apel) API ---
  app.get('/api/activity-schedules', async (req, res) => {
    if (doc) {
      try {
        const schedules = await getCachedData('activitySchedules', async () => {
          const sheet = await getOrCreateSheet('ActivitySchedules', [
            'id',
            'name',
            'activityType',
            'locationName',
            'coordinates',
            'radius',
            'day',
            'time',
            'isActive'
          ]);
          if (sheet) {
            const rows = await sheet.getRows();
            return rows.map(row => ({
              id: row.get('id'),
              name: row.get('name') || '',
              activityType: row.get('activityType') || 'senam',
              locationName: row.get('locationName') || 'Kantor Induk',
              coordinates: row.get('coordinates') || '',
              radius: parseInt(row.get('radius') || '200', 10) || 200,
              day: row.get('day') || 'Jumat',
              time: row.get('time') || '07:00',
              isActive: String(row.get('isActive')).toLowerCase() === 'true'
            }));
          }
          return [];
        });
        return res.json(schedules);
      } catch (error) {
        console.error('Error fetching activity schedules from spreadsheet:', error);
      }
    }
    res.json(db.activitySchedules);
  });

  app.post('/api/activity-schedules', async (req, res) => {
    const schedule = req.body;
    const newId = schedule.id ? String(schedule.id) : Date.now().toString();
    const inferredType =
      schedule.activityType === 'apel' || schedule.activityType === 'senam'
        ? schedule.activityType
        : String(schedule.name || '').toLowerCase().includes('apel')
          ? 'apel'
          : 'senam';

    const record = {
      id: newId,
      name: schedule.name || (inferredType === 'apel' ? 'Upacara Apel' : 'Senam Pagi'),
      activityType: inferredType,
      locationName: schedule.locationName || 'Kantor Induk',
      coordinates: schedule.coordinates || '',
      radius: parseInt(String(schedule.radius || 200), 10) || 200,
      day: schedule.day || 'Jumat',
      time: schedule.time || '07:00',
      isActive: schedule.isActive !== false
    };

    if (doc) {
      try {
        const sheet = await getOrCreateSheet('ActivitySchedules', [
          'id',
          'name',
          'activityType',
          'locationName',
          'coordinates',
          'radius',
          'day',
          'time',
          'isActive'
        ]);
        if (sheet) {
          await sheet.addRow({
            ...record,
            radius: record.radius.toString(),
            isActive: record.isActive.toString()
          });
          delete cache['activitySchedules'];
        }
      } catch (error) {
        console.error('Error saving activity schedule to spreadsheet:', error);
        return res.status(500).json({ success: false, message: 'Gagal menyimpan jadwal kegiatan ke spreadsheet' });
      }
    } else {
      db.activitySchedules.push(record);
    }

    res.json({ success: true, id: newId, schedule: record, message: 'Jadwal kegiatan berhasil disimpan' });
  });

  app.put('/api/activity-schedules/:id', async (req, res) => {
    const { id } = req.params;
    const updates = req.body;
    const inferredType =
      updates.activityType === 'apel' || updates.activityType === 'senam'
        ? updates.activityType
        : updates.name
          ? (String(updates.name).toLowerCase().includes('apel') ? 'apel' : 'senam')
          : undefined;

    if (doc) {
      try {
        const sheet = await getOrCreateSheet('ActivitySchedules', [
          'id',
          'name',
          'activityType',
          'locationName',
          'coordinates',
          'radius',
          'day',
          'time',
          'isActive'
        ]);
        if (sheet) {
          const rows = await sheet.getRows();
          const rowToUpdate = rows.find(r => String(r.get('id')) === String(id));
          if (!rowToUpdate) {
            return res.status(404).json({ success: false, message: 'Jadwal kegiatan tidak ditemukan' });
          }
          if (updates.name !== undefined) rowToUpdate.set('name', updates.name);
          if (inferredType !== undefined) rowToUpdate.set('activityType', inferredType);
          if (updates.locationName !== undefined) rowToUpdate.set('locationName', updates.locationName);
          if (updates.coordinates !== undefined) rowToUpdate.set('coordinates', updates.coordinates);
          if (updates.radius !== undefined) rowToUpdate.set('radius', String(updates.radius || 200));
          if (updates.day !== undefined) rowToUpdate.set('day', updates.day);
          if (updates.time !== undefined) rowToUpdate.set('time', updates.time);
          if (updates.isActive !== undefined) rowToUpdate.set('isActive', Boolean(updates.isActive).toString());
          await rowToUpdate.save();
          delete cache['activitySchedules'];
        }
      } catch (error) {
        console.error('Error updating activity schedule in spreadsheet:', error);
        return res.status(500).json({ success: false, message: 'Gagal memperbarui jadwal kegiatan' });
      }
    } else {
      const idx = db.activitySchedules.findIndex((s: any) => String(s.id) === String(id));
      if (idx === -1) {
        return res.status(404).json({ success: false, message: 'Jadwal kegiatan tidak ditemukan' });
      }
      db.activitySchedules[idx] = {
        ...db.activitySchedules[idx],
        ...updates,
        ...(inferredType ? { activityType: inferredType } : {})
      };
    }

    res.json({ success: true, message: 'Jadwal kegiatan berhasil diperbarui' });
  });

  app.delete('/api/activity-schedules/:id', async (req, res) => {
    const { id } = req.params;
    if (doc) {
      try {
        const sheet = await getSheet('ActivitySchedules');
        if (sheet) {
          const rows = await sheet.getRows();
          const rowToDelete = rows.find(r => String(r.get('id')) === String(id));
          if (rowToDelete) {
            await rowToDelete.delete();
            delete cache['activitySchedules'];
          }
        }
      } catch (error) {
        console.error('Error deleting activity schedule from spreadsheet:', error);
        return res.status(500).json({ success: false, message: 'Gagal menghapus jadwal kegiatan' });
      }
    } else {
      db.activitySchedules = db.activitySchedules.filter((s: any) => String(s.id) !== String(id));
    }

    res.json({ success: true, message: 'Jadwal kegiatan berhasil dihapus' });
  });

  // --- Activity Attendance API (Separate Sheets: AbsensiSenam & AbsensiApel) ---
  const ACTIVITY_HEADERS = [
    'id',
    'nip',
    'name',
    'activityId',
    'activityName',
    'date',
    'time',
    'location',
    'coordinates',
    'distance',
    'status',
    'photoUrl'
  ];

  const getActivitySheetName = (type: string) => (type === 'apel' ? 'AbsensiApel' : 'AbsensiSenam');
  const getActivityCacheKey = (type: string) => (type === 'apel' ? 'apelAttendance' : 'senamAttendance');

  const fetchActivityRowsByType = async (type: 'senam' | 'apel') => {
    const sheetName = getActivitySheetName(type);
    const cacheKey = getActivityCacheKey(type);

    if (doc) {
      return await getCachedData(cacheKey, async () => {
        const sheet = await getOrCreateSheet(sheetName, ACTIVITY_HEADERS);
        if (!sheet) return [];
        const rows = await sheet.getRows();
        return rows.map(row => ({
          id: row.get('id'),
          nip: row.get('nip'),
          name: row.get('name'),
          activityId: row.get('activityId') || '',
          activityName: row.get('activityName') || (type === 'apel' ? 'Upacara Apel' : 'Senam Pagi'),
          activityType: type,
          date: row.get('date'),
          time: row.get('time'),
          location: row.get('location') || '',
          coordinates: row.get('coordinates') || '',
          distance: row.get('distance') ? Number(row.get('distance')) : 0,
          status: row.get('status') || 'Hadir',
          photoUrl: row.get('photoUrl') && String(row.get('photoUrl')).startsWith('data:')
            ? `/api/activity-attendance/${type}/${row.get('id')}/photo`
            : (row.get('photoUrl') || '')
        }));
      });
    }

    const list = type === 'apel' ? db.apelAttendance : db.senamAttendance;
    return list.map((a: any) => ({
      ...a,
      activityType: type,
      photoUrl: a.photoUrl && typeof a.photoUrl === 'string' && a.photoUrl.startsWith('data:')
        ? `/api/activity-attendance/${type}/${a.id}/photo`
        : (a.photoUrl || '')
    }));
  };

  app.get('/api/activity-attendance', async (req, res) => {
    const { type = 'all', startDate, endDate, nip } = req.query;
    try {
      let records: any[] = [];
      if (type === 'senam') {
        records = await fetchActivityRowsByType('senam');
      } else if (type === 'apel') {
        records = await fetchActivityRowsByType('apel');
      } else {
        const [senamRows, apelRows] = await Promise.all([
          fetchActivityRowsByType('senam'),
          fetchActivityRowsByType('apel')
        ]);
        records = [...senamRows, ...apelRows];
      }

      if (startDate && endDate) {
        records = records.filter(r => r.date >= String(startDate) && r.date <= String(endDate));
      }
      if (nip) {
        records = records.filter(r => String(r.nip) === String(nip));
      }

      records.sort((a, b) => {
        const keyA = `${a.date || ''} ${a.time || ''}`;
        const keyB = `${b.date || ''} ${b.time || ''}`;
        return keyB.localeCompare(keyA);
      });

      res.json(records);
    } catch (error) {
      console.error('Error fetching activity attendance:', error);
      res.status(500).json({ success: false, message: 'Gagal mengambil data absensi kegiatan' });
    }
  });

  app.get('/api/activity-attendance/:type/:id/photo', async (req, res) => {
    const { type, id } = req.params;
    const normalizedType: 'senam' | 'apel' = type === 'apel' ? 'apel' : 'senam';

    try {
      let photoUrl = '';
      if (doc) {
        const sheet = await getOrCreateSheet(getActivitySheetName(normalizedType), ACTIVITY_HEADERS);
        if (!sheet) return res.status(500).send('Database unavailable');
        const rows = await sheet.getRows();
        const targetRow = rows.find(row => String(row.get('id')) === String(id));
        if (!targetRow) return res.status(404).send('Not found');
        photoUrl = targetRow.get('photoUrl') || '';
      } else {
        const list = normalizedType === 'apel' ? db.apelAttendance : db.senamAttendance;
        const target = list.find((a: any) => String(a.id) === String(id));
        if (!target) return res.status(404).send('Not found');
        photoUrl = target.photoUrl || '';
      }

      if (!photoUrl || !photoUrl.startsWith('data:')) {
        return res.status(404).send('No photo for this record');
      }

      const matches = photoUrl.match(/^data:([^;]+);base64,(.+)$/);
      if (!matches || matches.length !== 3) {
        return res.status(400).send('Invalid photo data');
      }

      const mimeType = matches[1];
      const buffer = Buffer.from(matches[2], 'base64');
      res.set('Content-Type', mimeType);
      res.send(buffer);
    } catch (e) {
      console.error('Error serving activity attendance photo:', e);
      res.status(500).send('Internal error');
    }
  });

  app.post('/api/activity-attendance', async (req, res) => {
    const data = req.body;
    const normalizedType: 'senam' | 'apel' =
      data.activityType === 'apel' || String(data.activityName || '').toLowerCase().includes('apel')
        ? 'apel'
        : 'senam';

    // Enforce Server Time (Asia/Jakarta)
    const now = new Date();
    const timeFormatter = new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit', hour12: false });
    const serverTimeStr = timeFormatter.format(now).replace('.', ':');
    const dateFormatter = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit' });
    const parts = dateFormatter.formatToParts(now);
    const serverDateStr = `${parts.find(p => p.type === 'year')?.value}-${parts.find(p => p.type === 'month')?.value}-${parts.find(p => p.type === 'day')?.value}`;

    const newId = Date.now().toString();
    let photoUrlToSave = data.photoUrl || '';
    if (photoUrlToSave.length > 49000) {
      photoUrlToSave = 'Image too large to save in spreadsheet';
    }

    const rowPayload = {
      id: newId,
      nip: data.nip || 'N/A',
      name: data.name || 'N/A',
      activityId: data.activityId || '',
      activityName: data.activityName || (normalizedType === 'apel' ? 'Upacara Apel' : 'Senam Pagi'),
      date: serverDateStr,
      time: serverTimeStr,
      location: data.location || '',
      coordinates: data.coordinates || '',
      distance: data.distance !== undefined ? String(Math.round(Number(data.distance))) : '0',
      status: data.status || 'Hadir',
      photoUrl: photoUrlToSave
    };

    try {
      const existing = await fetchActivityRowsByType(normalizedType);
      const alreadyChecked = existing.some((r: any) =>
        String(r.nip) === String(rowPayload.nip) &&
        r.date === rowPayload.date &&
        ((rowPayload.activityId && String(r.activityId) === String(rowPayload.activityId)) ||
          r.activityName === rowPayload.activityName)
      );

      if (alreadyChecked) {
        return res.status(400).json({
          success: false,
          message: `Anda sudah melakukan absensi ${rowPayload.activityName} hari ini.`
        });
      }

      if (doc) {
        const sheet = await getOrCreateSheet(getActivitySheetName(normalizedType), ACTIVITY_HEADERS);
        if (sheet) {
          await sheet.addRow(rowPayload);
          delete cache[getActivityCacheKey(normalizedType)];
        }
      } else {
        const list = normalizedType === 'apel' ? db.apelAttendance : db.senamAttendance;
        list.push({ ...rowPayload, activityType: normalizedType });
      }

      res.json({ success: true, id: newId, message: `Absensi ${rowPayload.activityName} berhasil dicatat` });
    } catch (error) {
      console.error('Error saving activity attendance:', error);
      res.status(500).json({ success: false, message: 'Gagal menyimpan absensi kegiatan' });
    }
  });

  app.delete('/api/activity-attendance/:type/:id', async (req, res) => {
    const { type, id } = req.params;
    const normalizedType: 'senam' | 'apel' = type === 'apel' ? 'apel' : 'senam';
    if (doc) {
      try {
        const sheet = await getSheet(getActivitySheetName(normalizedType));
        if (sheet) {
          const rows = await sheet.getRows();
          const rowToDelete = rows.find(r => String(r.get('id')) === String(id));
          if (rowToDelete) {
            await rowToDelete.delete();
            delete cache[getActivityCacheKey(normalizedType)];
          }
        }
      } catch (error) {
        console.error('Error deleting activity attendance:', error);
        return res.status(500).json({ success: false, message: 'Gagal menghapus data absensi kegiatan' });
      }
    } else {
      if (normalizedType === 'apel') {
        db.apelAttendance = db.apelAttendance.filter((a: any) => String(a.id) !== String(id));
      } else {
        db.senamAttendance = db.senamAttendance.filter((a: any) => String(a.id) !== String(id));
      }
    }
    res.json({ success: true, message: 'Data absensi kegiatan berhasil dihapus' });
  });

  const escapeHtml = (str: string) =>
    String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

  const getCurrentGeneralSettings = async (): Promise<{ appName: string; appLogo: string }> => {
    const fallbackName =
      String(db.settings?.generalSettings?.appName || db.settings?.appName || 'Absensi Digital').trim() ||
      'Absensi Digital';
    const fallbackLogo = String(
      (db.settings?.generalSettings as Record<string, unknown> | undefined)?.appLogo || ''
    ).trim();
    if (doc) {
      try {
        const settingsPayload = await getCachedData('settings', async () => {
          const sheet = await getOrCreateSheet('Settings', ['key', 'value']);
          if (sheet) {
            const rows = await sheet.getRows();
            const settings: Record<string, any> = {};
            rows.forEach((row) => {
              try {
                settings[row.get('key')] = JSON.parse(row.get('value'));
              } catch {
                settings[row.get('key')] = row.get('value');
              }
            });
            return settings;
          }
          return {};
        });
        const configuredName = String(
          settingsPayload?.generalSettings?.appName || settingsPayload?.appName || ''
        ).trim();
        const configuredLogo = String(
          settingsPayload?.generalSettings?.appLogo || ''
        ).trim();
        return {
          appName: configuredName || fallbackName,
          appLogo: configuredLogo || fallbackLogo
        };
      } catch (error) {
        console.error('Error reading generalSettings:', error);
      }
    }
    return { appName: fallbackName, appLogo: fallbackLogo };
  };

  const getAppLogoVersion = (appLogo: string): string => {
    if (!appLogo) return 'default';
    return crypto.createHash('sha256').update(appLogo).digest('hex').slice(0, 12);
  };

  const parseDataUrl = (value: string): { mimeType: string; buffer: Buffer } | null => {
    const match = value.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/);
    if (!match) return null;
    try {
      return {
        mimeType: match[1].toLowerCase(),
        buffer: Buffer.from(match[2].replace(/\s+/g, ''), 'base64')
      };
    } catch {
      return null;
    }
  };

  const isHttpUrl = (value: string): boolean => {
    try {
      const parsed = new URL(value);
      return parsed.protocol === 'https:' || parsed.protocol === 'http:';
    } catch {
      return false;
    }
  };

  const detectEdgeBackgroundColor = (
    width: number,
    height: number,
    data: Uint8Array | Buffer
  ): [number, number, number] => {
    const sampleCoords: [number, number][] = [
      [0, 0],
      [Math.max(0, width - 1), 0],
      [0, Math.max(0, height - 1)],
      [Math.max(0, width - 1), Math.max(0, height - 1)]
    ];
    const samples: [number, number, number][] = [];
    for (const [x, y] of sampleCoords) {
      const idx = (y * width + x) * 4;
      const a = data[idx + 3];
      if (a < 230) {
        return [255, 255, 255];
      }
      samples.push([data[idx], data[idx + 1], data[idx + 2]]);
    }
    const avgR = Math.round(samples.reduce((s, p) => s + p[0], 0) / samples.length);
    const avgG = Math.round(samples.reduce((s, p) => s + p[1], 0) / samples.length);
    const avgB = Math.round(samples.reduce((s, p) => s + p[2], 0) / samples.length);
    const isUniform = samples.every(
      ([r, g, b]) =>
        Math.abs(r - avgR) <= 28 &&
        Math.abs(g - avgG) <= 28 &&
        Math.abs(b - avgB) <= 28
    );
    return isUniform ? [avgR, avgG, avgB] : [255, 255, 255];
  };

  const renderSquarePng = (
    src: { width: number; height: number; data: Uint8Array | Buffer },
    size: number,
    maskable: boolean
  ): Buffer => {
    const [bgR, bgG, bgB] = detectEdgeBackgroundColor(src.width, src.height, src.data);
    const dst = new PNG({ width: size, height: size });
    for (let i = 0; i < size * size * 4; i += 4) {
      dst.data[i] = bgR;
      dst.data[i + 1] = bgG;
      dst.data[i + 2] = bgB;
      dst.data[i + 3] = 255;
    }

    const innerSize = maskable ? Math.round(size * 0.8) : size;
    const scale = Math.min(innerSize / src.width, innerSize / src.height);
    const drawW = Math.max(1, Math.round(src.width * scale));
    const drawH = Math.max(1, Math.round(src.height * scale));
    const offsetX = Math.floor((size - drawW) / 2);
    const offsetY = Math.floor((size - drawH) / 2);

    const sampleChannel = (sx: number, sy: number) => {
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const x1 = Math.min(src.width - 1, x0 + 1);
      const y1 = Math.min(src.height - 1, y0 + 1);
      const fx = sx - x0;
      const fy = sy - y0;

      const i00 = (y0 * src.width + x0) * 4;
      const i10 = (y0 * src.width + x1) * 4;
      const i01 = (y1 * src.width + x0) * 4;
      const i11 = (y1 * src.width + x1) * 4;

      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const r = src.data[i00] * w00 + src.data[i10] * w10 + src.data[i01] * w01 + src.data[i11] * w11;
      const g = src.data[i00 + 1] * w00 + src.data[i10 + 1] * w10 + src.data[i01 + 1] * w01 + src.data[i11 + 1] * w11;
      const b = src.data[i00 + 2] * w00 + src.data[i10 + 2] * w10 + src.data[i01 + 2] * w01 + src.data[i11 + 2] * w11;
      const a = (src.data[i00 + 3] * w00 + src.data[i10 + 3] * w10 + src.data[i01 + 3] * w01 + src.data[i11 + 3] * w11) / 255;

      return [r, g, b, a];
    };

    for (let dy = 0; dy < drawH; dy++) {
      const sy = Math.max(0, Math.min(src.height - 1, ((dy + 0.5) / drawH) * src.height - 0.5));
      const py = offsetY + dy;
      if (py < 0 || py >= size) continue;
      for (let dx = 0; dx < drawW; dx++) {
        const sx = Math.max(0, Math.min(src.width - 1, ((dx + 0.5) / drawW) * src.width - 0.5));
        const px = offsetX + dx;
        if (px < 0 || px >= size) continue;
        const [r, g, b, a] = sampleChannel(sx, sy);
        const dstIdx = (py * size + px) * 4;
        dst.data[dstIdx] = Math.round(r * a + bgR * (1 - a));
        dst.data[dstIdx + 1] = Math.round(g * a + bgG * (1 - a));
        dst.data[dstIdx + 2] = Math.round(b * a + bgB * (1 - a));
        dst.data[dstIdx + 3] = 255;
      }
    }

    return PNG.sync.write(dst);
  };

  const renderedIconCache = new Map<string, Buffer>();
  const ALLOWED_ICON_SIZES = new Set([64, 180, 192, 512]);
  const CONVERTIBLE_MIME_TYPES = new Set(['image/jpeg', 'image/jpg', 'image/png']);

  const sendDefaultLogoFile = (res: express.Response) => {
    const candidates = [
      path.join(process.cwd(), 'public', 'logo.png'),
      path.join(process.cwd(), 'dist', 'logo.png')
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        res.setHeader('Cache-Control', 'no-cache, must-revalidate');
        return res.sendFile(candidate);
      }
    }
    return res.status(404).end();
  };

  app.get('/app-icon', async (req, res) => {
    const rawSize = Number(req.query.size);
    const size = ALLOWED_ICON_SIZES.has(rawSize) ? rawSize : 192;
    const maskable = req.query.maskable === '1' || req.query.maskable === 'true';

    try {
      const { appLogo } = await getCurrentGeneralSettings();
      if (!appLogo) {
        return sendDefaultLogoFile(res);
      }

      if (isHttpUrl(appLogo)) {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        return res.redirect(302, appLogo);
      }

      const parsed = parseDataUrl(appLogo);
      if (!parsed) {
        return sendDefaultLogoFile(res);
      }

      const version = getAppLogoVersion(appLogo);
      const etag = `"${version}-${size}-${maskable ? 1 : 0}"`;
      res.setHeader('ETag', etag);
      res.setHeader('Cache-Control', 'no-cache, must-revalidate');
      if (req.headers['if-none-match'] === etag) {
        return res.status(304).end();
      }

      if (!CONVERTIBLE_MIME_TYPES.has(parsed.mimeType)) {
        res.setHeader('Content-Type', parsed.mimeType);
        return res.send(parsed.buffer);
      }

      const cacheKey = `${version}:${size}:${maskable ? 1 : 0}`;
      let pngBuffer = renderedIconCache.get(cacheKey);
      if (!pngBuffer) {
        const decoded =
          parsed.mimeType === 'image/png'
            ? PNG.sync.read(parsed.buffer)
            : jpeg.decode(parsed.buffer, { useTArray: true, formatAsRGBA: true });
        pngBuffer = renderSquarePng(decoded, size, maskable);
        if (renderedIconCache.size >= 24) {
          renderedIconCache.clear();
        }
        renderedIconCache.set(cacheKey, pngBuffer);
      }

      res.setHeader('Content-Type', 'image/png');
      return res.send(pngBuffer);
    } catch (error) {
      console.error('Error serving dynamic app icon:', error);
      return sendDefaultLogoFile(res);
    }
  });

  const getManifestIcons = (appLogo: string) => {
    if (!appLogo) {
      return [
        { src: '/logo.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
        { src: '/logo.png', sizes: '512x512', type: 'image/png', purpose: 'any' }
      ];
    }
    if (isHttpUrl(appLogo)) {
      return [
        { src: appLogo, sizes: 'any', purpose: 'any' }
      ];
    }
    const parsed = parseDataUrl(appLogo);
    if (!parsed) {
      return [
        { src: '/logo.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
        { src: '/logo.png', sizes: '512x512', type: 'image/png', purpose: 'any' }
      ];
    }
    const version = getAppLogoVersion(appLogo);
    if (!CONVERTIBLE_MIME_TYPES.has(parsed.mimeType)) {
      return [
        { src: `/app-icon?v=${version}`, sizes: 'any', type: parsed.mimeType, purpose: 'any' }
      ];
    }
    return [
      {
        src: `/app-icon?size=192&v=${version}`,
        sizes: '192x192',
        type: 'image/png',
        purpose: 'any'
      },
      {
        src: `/app-icon?size=512&v=${version}`,
        sizes: '512x512',
        type: 'image/png',
        purpose: 'any'
      },
      {
        src: `/app-icon?size=512&maskable=1&v=${version}`,
        sizes: '512x512',
        type: 'image/png',
        purpose: 'maskable'
      }
    ];
  };

  const serveDynamicManifest = async (_req: express.Request, res: express.Response) => {
    const { appName, appLogo } = await getCurrentGeneralSettings();
    res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.json({
      id: '/',
      name: appName,
      short_name: appName,
      theme_color: '#14b8a6',
      background_color: '#ffffff',
      display: 'standalone',
      start_url: '/',
      scope: '/',
      icons: getManifestIcons(appLogo)
    });
  };

  app.get('/manifest.webmanifest', serveDynamicManifest);
  app.get('/manifest.json', serveDynamicManifest);

  app.get('/healthz', (req, res) => {
    res.status(200).json({ status: 'ok' });
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    const indexPath = path.join(distPath, 'index.html');
    app.use(express.static(distPath, { index: false }));
    app.get('*', async (_req, res) => {
      try {
        const { appName, appLogo } = await getCurrentGeneralSettings();
        const safeName = escapeHtml(appName);
        const logoVersion = getAppLogoVersion(appLogo);
        const faviconHref = appLogo
          ? (isHttpUrl(appLogo) ? escapeHtml(appLogo) : `/app-icon?size=192&v=${logoVersion}`)
          : '/logo.png';
        const appleTouchHref = appLogo
          ? (isHttpUrl(appLogo) ? escapeHtml(appLogo) : `/app-icon?size=180&v=${logoVersion}`)
          : '/logo.png';
        const manifestHref = `/manifest.webmanifest?v=${encodeURIComponent(`${appName}-${logoVersion}`)}`;

        let html = fs.readFileSync(indexPath, 'utf-8');
        html = html.replace(
          /<meta\s+name=["']apple-mobile-web-app-title["']\s+content=["'][^"']*["']\s*\/?>/i,
          () => `<meta name="apple-mobile-web-app-title" content="${safeName}" />`
        );
        html = html.replace(
          /<link\s+rel=["']icon["'][^>]*\/?>/i,
          () => `<link rel="icon" type="image/png" href="${faviconHref}" />`
        );
        html = html.replace(
          /<link\s+rel=["']apple-touch-icon["'][^>]*\/?>/i,
          () => `<link rel="apple-touch-icon" sizes="180x180" href="${appleTouchHref}" />`
        );
        html = html.replace(
          /<link\s+rel=["']manifest["'][^>]*\/?>/i,
          () => `<link rel="manifest" href="${escapeHtml(manifestHref)}" />`
        );
        html = html.replace(/<title>[\s\S]*?<\/title>/i, () => `<title>${safeName}</title>`);
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.send(html);
      } catch {
        res.sendFile(indexPath);
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
