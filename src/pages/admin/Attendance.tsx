import { getServerTime } from '@/lib/time';
import { useState, useEffect, useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Download, Search, Plus, Upload, Trash2, Users, TrendingUp, Clock, CalendarDays, Award, AlertTriangle, Timer, Check, X, RefreshCw, FileText } from "lucide-react";
import { toast } from "sonner";
import ExcelJS from 'exceljs';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer, AreaChart, Area, BarChart, Bar, LabelList } from 'recharts';
import { format } from 'date-fns';
import ActivityScheduleManager from "@/components/ActivityScheduleManager";

export interface GeneralSettings {
  companyName?: string;
  headName?: string;
  pimpinanName?: string;
  email?: string;
  address?: string;
  mainLocation?: string;
}

export interface AbsensiSettings {
  tolerance?: string;
  enableCountdown?: boolean;
  enableEarlyCheckout?: boolean;
  enableLateCheckIn?: boolean;
}

export interface Employee {
  id?: string;
  nip: string;
  name: string;
  unit?: string;
  office?: string;
  office2?: string;
}

export interface Shift {
  id?: string;
  name: string;
  startTime?: string;
  endTime?: string;
  fridayEndTime?: string;
  saturdayEndTime?: string;
  checkInAfterMinutes?: number | string;
  isOffSunday?: boolean;
  isOffHoliday?: boolean;
  isActive?: boolean;
}

export interface AttendanceRecord {
  id: string;
  nip: string;
  name: string;
  date: string;
  time?: string;
  type: string;
  status: string;
  shift?: string;
  location?: unknown;
  photoUrl?: string;
}

export interface ProcessedSession {
  inRecord: AttendanceRecord | null;
  outRecord: AttendanceRecord | null;
  leaveRecord: AttendanceRecord | null;
}

export default function AdminAttendance() {
  const [searchParams, setSearchParams] = useSearchParams();
  const currentTab = searchParams.get("tab") || "harian";

  const handleTabChange = (value: string) => {
    setSearchParams({ tab: value });
  };

  const [generalSettings, setGeneralSettings] = useState<GeneralSettings>({});
  const puskesmasName = generalSettings.companyName || "Puskesmas Sehat";
  const pimpinanName = generalSettings.headName || "Dr. Budi Santoso";

  const [absensiSettings, setAbsensiSettings] = useState<AbsensiSettings>({});
  const [shifts, setShifts] = useState<Shift[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [previewAttachment, setPreviewAttachment] = useState<{ url: string; title: string } | null>(null);
  const [activityAttendance, setActivityAttendance] = useState<any[]>([]);
  const [activityFilterType, setActivityFilterType] = useState<string>("all");
  const [activitySearch, setActivitySearch] = useState<string>("");

  useEffect(() => {
    const fetchEmployees = async () => {
      try {
        const response = await fetch('/api/employees');
        if (response.ok) {
          const data = await response.json();
          setEmployees(data);
        } else {
          toast.error('Gagal mengambil data karyawan');
        }
      } catch (error) {
        console.error('Failed to fetch employees:', error);
        toast.error('Terjadi kesalahan jaringan saat mengambil data karyawan');
      }
    };
    fetchEmployees();
  }, []);

  useEffect(() => {
    const fetchData = async () => {
      try {
        const [setRes, shiftRes] = await Promise.all([
          fetch('/api/settings'),
          fetch('/api/shifts')
        ]);
        if (setRes.ok) {
          const data = await setRes.json();
          if (data.generalSettings) setGeneralSettings(data.generalSettings);
          if (data.absensiSettings) setAbsensiSettings(data.absensiSettings);
        } else {
           toast.error('Gagal mengambil data pengaturan');
        }
        if (shiftRes.ok) {
          const shiftData = await shiftRes.json();
          setShifts(shiftData);
        } else {
           toast.error('Gagal mengambil data shift');
        }
      } catch (error) {
        console.error('Failed to fetch:', error);
        toast.error('Terjadi kesalahan jaringan saat mengambil data pengaturan/shift');
      }
    };
    fetchData();
  }, []);

  // State for Absensi Bulanan
  const today = getServerTime();
  const firstDayOfMonth = format(new Date(today.getFullYear(), today.getMonth(), 1), 'yyyy-MM-dd');
  const lastDayOfMonth = format(new Date(today.getFullYear(), today.getMonth() + 1, 0), 'yyyy-MM-dd');
  
  const [startDate, setStartDate] = useState(firstDayOfMonth);
  const [endDate, setEndDate] = useState(lastDayOfMonth);

  const parseLocalDate = (dateStr: string) => {
    const [y, m, d] = dateStr.split('-').map(Number);
    return new Date(y, (m || 1) - 1, d || 1);
  };

  // Generate dates array for the table header
  const getDatesInRange = (start: string, end: string) => {
    const dateArray: string[] = [];
    if (!start || !end) return dateArray;
    const currentDate = parseLocalDate(start);
    const stopDate = parseLocalDate(end);
    while (currentDate <= stopDate) {
      dateArray.push(format(new Date(currentDate), 'yyyy-MM-dd'));
      currentDate.setDate(currentDate.getDate() + 1);
    }
    return dateArray;
  };

  const dates = getDatesInRange(startDate, endDate);

  const [attendanceData, setAttendanceData] = useState<AttendanceRecord[]>([]);
  const [harianDate, setHarianDate] = useState(format(today, 'yyyy-MM-dd'));
  const [harianSearch, setHarianSearch] = useState('');
  const [harianSelectedNip, setHarianSelectedNip] = useState('all');
  const [harianAttendanceData, setHarianAttendanceData] = useState<AttendanceRecord[]>([]);
  const [hasFetchedHarian, setHasFetchedHarian] = useState(false);
  const [isLoadingHarian, setIsLoadingHarian] = useState(false);

  const fetchAttendance = async () => {
    try {
      try {
        await fetch('/api/attendance/auto-checkout-check', { method: 'POST' });
      } catch (e) {
        if (e instanceof TypeError && e.message.includes('fetch')) {
          // Ignore
        } else {
          console.error('Failed auto-checkout check', e);
        }
      }

      // Fetch 3 extra days prior to startDate to accurately detect cross-month consecutive S/D streaks
      let fetchStartDate = startDate;
      if (startDate) {
        const prevObj = parseLocalDate(startDate);
        prevObj.setDate(prevObj.getDate() - 3);
        fetchStartDate = format(prevObj, 'yyyy-MM-dd');
      }
      
      const response = await fetch(`/api/attendance?startDate=${fetchStartDate}&endDate=${endDate}`);
      if (response.ok) {
        const data = await response.json();
        setAttendanceData(data);
      } else {
        toast.error('Gagal mengambil data absensi');
      }
    } catch (error) {
      if (error instanceof TypeError && error.message.includes('fetch')) return;
      console.error('Failed to fetch attendance:', error);
      toast.error('Terjadi kesalahan jaringan saat mengambil data absensi');
    }
  };

  const fetchHarianAttendance = async (targetDate: string) => {
    if (!targetDate) return;
    setIsLoadingHarian(true);
    try {
      const [y, m, d] = targetDate.split('-').map(Number);
      const targetObj = new Date(y, m - 1, d);
      const prevObj = new Date(targetObj.getTime() - 86400000);
      const prevDateStr = format(prevObj, 'yyyy-MM-dd');

      const response = await fetch(`/api/attendance?startDate=${prevDateStr}&endDate=${targetDate}`);
      if (response.ok) {
        const data = await response.json();
        setHarianAttendanceData(data);
        setHasFetchedHarian(true);
      } else {
        toast.error('Gagal mengambil data absensi harian');
      }
    } catch (error) {
      if (error instanceof TypeError && error.message.includes('fetch')) return;
      console.error('Failed to fetch daily attendance:', error);
    } finally {
      setIsLoadingHarian(false);
    }
  };

  const fetchActivityAttendance = async () => {
    try {
      const res = await fetch('/api/activity-attendance');
      if (res.ok) {
        const data = await res.json();
        setActivityAttendance(data);
      }
    } catch (err) {
      if (err instanceof TypeError && err.message.includes('fetch')) return;
      console.error('Failed to fetch activity attendance:', err);
    }
  };

  useEffect(() => {
    fetchAttendance();
    fetchActivityAttendance();
  }, []);

  useEffect(() => {
    fetchHarianAttendance(harianDate);
  }, [harianDate]);

  const parseTime = (timeStr: string) => {
    if (!timeStr) return 0;
    let clean = timeStr.replace(/\./g, ':').trim().toUpperCase();
    let isPM = clean.includes('PM');
    let isAM = clean.includes('AM');
    clean = clean.replace(/[A-Z]/g, '').trim();
    const parts = clean.split(':');
    let h = parseInt(parts[0] || '0', 10);
    let m = parseInt(parts[1] || '0', 10);
    if (isPM && h !== 12) h += 12;
    if (isAM && h === 12) h = 0;
    return h * 60 + m;
  };

  const getShiftForTime = (timeMinutes: number, unit?: string, shiftName?: string, dateStr?: string) => {
    const defaultTol = (absensiSettings?.tolerance !== undefined && absensiSettings?.tolerance !== '' && !isNaN(Number(absensiSettings.tolerance)))
      ? parseInt(String(absensiSettings.tolerance), 10)
      : 15;
    if (!shifts || shifts.length === 0) return { name: "Pagi", start: 8 * 60, end: 16 * 60, tolerance: isNaN(defaultTol) ? 15 : defaultTol };
    
    const activeShiftsRaw = shifts.filter(s => s.isActive);
    const exactShift = shiftName ? (activeShiftsRaw.find(s => s.name === shiftName) || shifts.find(s => s.name === shiftName)) : undefined;

    let bestShift = exactShift;
    if (!bestShift) {
      const specificShifts = activeShiftsRaw.filter(s => s.unit && s.unit === unit);
      const generalShifts = activeShiftsRaw.filter(s => !s.unit || s.unit === 'none' || s.unit === '');
      
      const activeShifts = specificShifts.length > 0 ? specificShifts : generalShifts;
      if (activeShifts.length === 0) return { name: "Pagi", start: 8 * 60, end: 16 * 60, tolerance: isNaN(defaultTol) ? 15 : defaultTol };

      bestShift = activeShifts[0];
      let minDiff = Infinity;
      
      // Evaluate closest shift start time
      activeShifts.forEach(shift => {
        const startMinutes = parseTime(shift.startTime || '');
        let diff = Math.abs(timeMinutes - startMinutes);
        // handling wrapping across midnight
        if (diff > 720) diff = 1440 - diff;
        
        if (diff < minDiff) {
          minDiff = diff;
          bestShift = shift;
        }
      });
    }

    const refDate = dateStr ? parseLocalDate(dateStr) : getServerTime();
    const day = refDate.getDay();
    let endTimeStr = bestShift.endTime || '';
    if (day === 5 && bestShift.fridayEndTime) {
      endTimeStr = bestShift.fridayEndTime;
    } else if (day === 6 && bestShift.saturdayEndTime) {
      endTimeStr = bestShift.saturdayEndTime;
    }

    const globalTol = absensiSettings?.tolerance;
    const parsedTol = (globalTol !== undefined && globalTol !== '' && !isNaN(Number(globalTol)))
      ? parseInt(String(globalTol), 10)
      : parseInt(String(bestShift.checkInAfterMinutes ?? '15'), 10);

    return {
      name: bestShift.name,
      start: parseTime(bestShift.startTime || ''),
      end: parseTime(endTimeStr),
      tolerance: isNaN(parsedTol) ? 15 : parsedTol
    };
  };

  const isLeaveOrAlphaRecord = (record: AttendanceRecord | null) => {
    if (!record) return false;
    const t = String(record.type || '').toLowerCase().trim();
    const s = String(record.status || '').toLowerCase().trim();
    const leaveTokens = ['izin', 'ijin', 'sakit', 'cuti', 'dinas_luar', 'dinas luar', 'pending', 'alpha', 'alpa'];
    return leaveTokens.includes(t) || leaveTokens.includes(s);
  };

  const isDateInLeaveRange = (leaveRecord: AttendanceRecord | null, checkDateStr: string) => {
    if (!isLeaveOrAlphaRecord(leaveRecord) || !leaveRecord) return false;
    
    const startDateVal = leaveRecord.date;
    const endDateVal = (leaveRecord.location as { endDate?: string })?.endDate || startDateVal;
    
    return checkDateStr >= startDateVal && checkDateStr <= endDateVal;
  };

  // Process attendance data for Harian using selected harianDate
  const selectedHarianDate = harianDate || format(today, 'yyyy-MM-dd');
  const sourceHarianRecords = hasFetchedHarian ? harianAttendanceData : attendanceData;

  const normalizeSortTime = (timeStr?: string) => {
    if (!timeStr || timeStr === '-') return '00:00';
    const clean = timeStr.replace(/\./g, ':').replace(/[^\d:]/g, '');
    const [h = '0', m = '0'] = clean.split(':');
    return `${String(parseInt(h, 10) || 0).padStart(2, '0')}:${String(parseInt(m, 10) || 0).padStart(2, '0')}`;
  };
  
  // Get all attendance data sorted by date and time to process chronologically
  const sortedRecords = [...sourceHarianRecords].sort((a, b) => {
      const dateA = new Date(`${a.date}T${normalizeSortTime(a.time)}:00`);
      const dateB = new Date(`${b.date}T${normalizeSortTime(b.time)}:00`);
      return dateA.getTime() - dateB.getTime();
  });

  const processedHarianRaw: ProcessedSession[] = [];
  
  // Group by NIP first to process each person's timeline
  const nipGroups = sortedRecords.reduce((acc: Record<string, AttendanceRecord[]>, curr: AttendanceRecord) => {
      if (!acc[curr.nip]) acc[curr.nip] = [];
      acc[curr.nip].push(curr);
      return acc;
  }, {});

  Object.values(nipGroups).forEach((records: AttendanceRecord[]) => {
      let currentSession: ProcessedSession | null = null;
      
      records.forEach((record: AttendanceRecord) => {
          const isLeave = ['izin', 'sakit', 'Cuti', 'dinas_luar', 'pending'].includes(record.type) || ['izin', 'Sakit', 'Cuti', 'Dinas Luar', 'pending'].includes(record.status);
          
          if (isLeave) {
              if (record.status !== 'Ditolak' && isDateInLeaveRange(record, selectedHarianDate)) {
                  processedHarianRaw.push({ inRecord: null, outRecord: null, leaveRecord: record });
              }
          } else if (record.type === 'in') {
              // If there was an unclosed session, push it if it started on selectedHarianDate
              if (currentSession && currentSession.inRecord?.date === selectedHarianDate) {
                  processedHarianRaw.push({ ...currentSession });
              }
              currentSession = { inRecord: record, outRecord: null, leaveRecord: null };
          } else if (record.type === 'out') {
              if (currentSession) {
                  currentSession.outRecord = record;
                  if (currentSession.inRecord?.date === selectedHarianDate) {
                      processedHarianRaw.push({ ...currentSession });
                  }
                  currentSession = null;
              } else {
                  // Orphaned out record (e.g. checked out without checking in)
                  if (record.date === selectedHarianDate) {
                      processedHarianRaw.push({ inRecord: null, outRecord: record, leaveRecord: null });
                  }
              }
          }
      });
      // If there's an unclosed session remaining for selectedHarianDate
      if (currentSession && currentSession.inRecord?.date === selectedHarianDate) {
          processedHarianRaw.push({ ...currentSession });
      }
  });

  const processedHarian = processedHarianRaw.map((session: ProcessedSession) => {
    const { inRecord, outRecord, leaveRecord } = session;
    const baseRecord = inRecord || outRecord || leaveRecord;
    if (!baseRecord) return null;
    
    const isIzin = !!leaveRecord || ['izin', 'Sakit', 'Cuti', 'Dinas Luar', 'pending'].includes(baseRecord.status);
    const locationVal = typeof baseRecord.location === 'object' && baseRecord.location !== null ? (baseRecord.location as { reason?: string; address?: string }).reason || (baseRecord.location as { reason?: string; address?: string }).address || JSON.stringify(baseRecord.location) : (baseRecord.location as string);
    
    let shiftDisplay = baseRecord.shift || "-";
    if (inRecord && inRecord.time && inRecord.time !== "-") {
      const empUnit = employees.find(e => e.nip === baseRecord.nip)?.unit;
      const t = parseTime(inRecord.time);
      const shift = getShiftForTime(t, empUnit);
      if (shift && shift.name) {
        shiftDisplay = shift.name;
      }
    }

    let displayStatus = inRecord?.status || outRecord?.status || leaveRecord?.status || baseRecord.status;
    if (leaveRecord && leaveRecord.status === 'pending') {
        const leaveLabel = leaveRecord.type === 'dinas_luar' ? 'Dinas Luar' : leaveRecord.type === 'sakit' ? 'Sakit' : leaveRecord.type === 'Cuti' ? 'Cuti' : 'Izin';
        displayStatus = `${leaveLabel} (Menunggu)`;
    } else if (inRecord && inRecord.status === 'pending_telat') {
        displayStatus = 'Menunggu Persetujuan (Telat)';
    } else if (inRecord && inRecord.status === 'Ditolak') {
        displayStatus = 'Ditolak (Telat)';
    } else if (outRecord && outRecord.status === 'Hadir (Pulang Cepat)') {
        displayStatus = outRecord.status;
    } else if (outRecord && outRecord.status === 'Hadir (Ganti Jaga)') {
        displayStatus = outRecord.status;
    } else if (inRecord && inRecord.status === 'Hadir (Ganti Jaga)') {
        displayStatus = inRecord.status;
    }

    return {
      nama: baseRecord.name,
      nip: baseRecord.nip,
      kantor: isIzin ? "-" : locationVal,
      shift: shiftDisplay,
      status: displayStatus,
      jamMasuk: inRecord ? inRecord.time : "-",
      jamKeluar: outRecord ? outRecord.time : "-",
      keterangan: isIzin ? locationVal : "-"
    };
  }).filter((row): row is NonNullable<typeof row> => row !== null);

  const displayHarian = processedHarian.filter(row => {
    const matchSelectedEmp = harianSelectedNip === 'all' || String(row.nip) === String(harianSelectedNip);
    const q = harianSearch.trim().toLowerCase();
    const matchSearch = !q || row.nama.toLowerCase().includes(q) || String(row.nip).toLowerCase().includes(q);
    return matchSelectedEmp && matchSearch;
  });

  // Process attendance data for Bulanan

  const getLeaveDayNumber = (leaveRecord: AttendanceRecord, checkDateStr: string) => {
    const startObj = parseLocalDate(leaveRecord.date);
    const checkObj = parseLocalDate(checkDateStr);
    const diffTime = checkObj.getTime() - startObj.getTime();
    const diffDays = Math.round(diffTime / (1000 * 60 * 60 * 24)); 
    return Math.max(1, diffDays + 1); // 1-indexed day (first day is day 1)
  };

  const resolveLeaveCode = (leaveRecord: AttendanceRecord) => {
    const statusLower = String(leaveRecord.status || '').toLowerCase().trim();
    const typeLower = String(leaveRecord.type || '').toLowerCase().trim();
    if (statusLower === 'pending') return 'P';
    if (statusLower === 'alpha' || statusLower === 'alpa' || typeLower === 'alpha' || typeLower === 'alpa') return 'A';
    if (statusLower === 'izin' || statusLower === 'ijin' || typeLower === 'izin' || typeLower === 'ijin') return 'I';
    if (statusLower === 'sakit' || typeLower === 'sakit') return 'S';
    if (statusLower === 'cuti' || typeLower === 'cuti') return 'C';
    if (statusLower === 'dinas luar' || statusLower === 'dinas_luar' || typeLower === 'dinas_luar' || typeLower === 'dinas luar') return 'D';
    return leaveRecord.status?.[0]?.toUpperCase() || 'M';
  };

  const isLateCheckInRecord = (inRecord: AttendanceRecord, dateStr: string, empUnit?: string) => {
    if (inRecord.status === 'Hadir (Telat)') return true;
    if (inRecord.status === 'Hadir (Ganti Jaga)') return false;
    if (!inRecord.time || inRecord.time === '-') return false;
    const t = parseTime(inRecord.time);
    const shift = getShiftForTime(t, empUnit, inRecord.shift, dateStr);
    let diff = t - shift.start;
    if (diff < -720) diff += 1440; // handle check-in right after midnight for night shift
    return diff > shift.tolerance;
  };

  const bulananData = employees.map(emp => {
    const empAttendance = attendanceData.filter(a => a.nip === emp.nip);
    const attendanceMap: Record<string, { code: string; label?: string; hours: number; color?: string; bgColor?: string; onlyIn?: boolean; isLate?: boolean; isCappedOut?: boolean } | string> = {};
    let totalHoursCount = 0;

    // Seed consecutive S/D streaks from up to 3 days before dates[0] for cross-month leave accuracy
    let streakS = 0;
    let streakD = 0;
    if (dates.length > 0) {
      const startObj = parseLocalDate(dates[0]);
      for (let offset = 3; offset >= 1; offset--) {
        const prevObj = new Date(startObj);
        prevObj.setDate(prevObj.getDate() - offset);
        const prevStr = format(prevObj, 'yyyy-MM-dd');
        const prevLeave = empAttendance.find(a => a.status !== 'Ditolak' && isDateInLeaveRange(a, prevStr));
        const prevCode = prevLeave ? resolveLeaveCode(prevLeave) : '-';
        if (prevCode === 'S') {
          streakS += 1;
          streakD = 0;
        } else if (prevCode === 'D') {
          streakD += 1;
          streakS = 0;
        } else {
          streakS = 0;
          streakD = 0;
        }
      }
    }

    let countS = 0;
    let countC = 0;
    let countI = 0;
    let countA = 0;
    let countD = 0;
    let countMOnTime = 0;
    let countLate = 0;
    let countedS = 0;
    let countedD = 0;

    dates.forEach(date => {
      // Find normal IN/OUT records for the exact date
      const exactRecords = empAttendance.filter(a => a.date === date);
      
      // Keep normal logic for IN/OUT
      const inRecord = exactRecords.find(a => a.type === 'in');
      let outRecord = exactRecords.find(a => a.type === 'out');
      
      // Find a multi-day (or single day) leave/alpha record that covers this date (exclude rejected leaves)
      const leaveRecord = empAttendance.find(a => a.status !== 'Ditolak' && isDateInLeaveRange(a, date));

      let statusInfo = { code: '-', hours: 0, onlyIn: false, bgColor: '', isLate: false, isCappedOut: false };

      if (leaveRecord) {
        const leaveCode = resolveLeaveCode(leaveRecord);
        statusInfo.code = leaveCode;
        if (leaveCode === 'P' || leaveCode === 'A') {
          statusInfo.hours = 0;
        } else if (leaveCode === 'S' || leaveCode === 'D') {
          const nextStreak = leaveCode === 'S' ? streakS + 1 : streakD + 1;
          statusInfo.hours = nextStreak <= 3 ? (6 + 25/60) : 0;
        } else {
          const dayNumber = getLeaveDayNumber(leaveRecord, date);
          statusInfo.hours = dayNumber <= 3 ? (6 + 25/60) : 0;
        }
      } else if (inRecord) {
        if (inRecord.status === 'pending_telat') {
          statusInfo.code = 'P';
          statusInfo.hours = 0;
          statusInfo.bgColor = 'bg-amber-100 dark:bg-amber-900/40';
        } else if (inRecord.status === 'Ditolak') {
          statusInfo.code = '-';
          statusInfo.hours = 0;
        } else {
          const isLate = isLateCheckInRecord(inRecord, date, emp.unit);
          statusInfo.code = isLate ? 'MT' : 'M';
          statusInfo.isLate = isLate;
          
          // Handle cross-midnight out record from the next day if missing today
          if (!outRecord) {
            const dateObj = parseLocalDate(date);
            const nextDay = new Date(dateObj.getTime() + 86400000);
            const nextDayStr = format(nextDay, 'yyyy-MM-dd');
            const nextDayOut = empAttendance.find(a => a.date === nextDayStr && a.type === 'out');
            const nextDayIn = empAttendance.find(a => a.date === nextDayStr && a.type === 'in');
            if (nextDayOut && !nextDayIn) {
              outRecord = nextDayOut;
            }
          }

          if (outRecord && outRecord.time) {
            // Calculate duration between inRecord.time and outRecord.time
            const inParts = (inRecord.time || '').split(/[:.]/);
            const outParts = (outRecord.time || '').split(/[:.]/);
            if (inParts.length >= 2 && outParts.length >= 2) {
               const inH = parseInt(inParts[0]), inM = parseInt(inParts[1]);
               const outH = parseInt(outParts[0]), outM = parseInt(outParts[1]);
               let durationH = outH - inH + (outM - inM) / 60;
               if (durationH < 0) durationH += 24; // Cross midnight
               statusInfo.hours = Number(durationH.toFixed(2));
            }
            statusInfo.onlyIn = false;
            if (isLate) {
              statusInfo.bgColor = 'bg-lime-50 dark:bg-lime-900/20';
            }
          } else {
            // Only 'in' record
            statusInfo.hours = 6;
            statusInfo.onlyIn = true;
            statusInfo.bgColor = 'bg-yellow-200 dark:bg-yellow-900/50';
          }
        }
      } else if (outRecord) {
         // Check if this outRecord belongs to yesterday's inRecord.
         // If it does, we shouldn't mark it as 'M' today.
         const dateObj = parseLocalDate(date);
         const prevDay = new Date(dateObj.getTime() - 86400000);
         const prevDayStr = format(prevDay, 'yyyy-MM-dd');
         
         const prevDayIn = empAttendance.find(a => a.date === prevDayStr && a.type === 'in');
         if (prevDayIn) {
             statusInfo.code = '-'; // Belongs to yesterday's shift
         } else {
             statusInfo.code = 'M';
         }
      }

      // Update monthly summary counters and consecutive S/D streaks
      if (statusInfo.code === 'S') {
        countS += 1;
        streakS += 1;
        streakD = 0;
        if (streakS <= 3) {
          countedS += 1;
        } else {
          statusInfo.isCappedOut = true;
        }
      } else if (statusInfo.code === 'D') {
        countD += 1;
        streakD += 1;
        streakS = 0;
        if (streakD <= 3) {
          countedD += 1;
        } else {
          statusInfo.isCappedOut = true;
        }
      } else {
        streakS = 0;
        streakD = 0;
        if (statusInfo.code === 'C') countC += 1;
        else if (statusInfo.code === 'I') countI += 1;
        else if (statusInfo.code === 'A') countA += 1;
        else if (statusInfo.code === 'MT') countLate += 1;
        else if (statusInfo.code === 'M') countMOnTime += 1;
      }
      
      attendanceMap[date] = statusInfo;
      totalHoursCount += statusInfo.hours;
    });

    const countMTotal = countMOnTime + countLate;
    const jumlahKehadiran = countMTotal + countedD + countedS;
    
    return {
      nama: emp.name,
      nip: emp.nip,
      totalHours: Number(totalHoursCount.toFixed(2)) + " jam",
      attendance: attendanceMap,
      counts: {
        S: countS,
        C: countC,
        I: countI,
        A: countA,
        D: countD,
        M: countMTotal,
        MOnTime: countMOnTime,
        T: countLate,
        countedS,
        countedD,
        excessS: countS - countedS,
        excessD: countD - countedD,
        jumlahKehadiran
      }
    };
  });

  const displayBulanan = bulananData;

  const getStatusColor = (status: string) => {
    if (status?.includes('(Menunggu)')) return 'text-rose-500 font-medium';
    switch (status) {
      case 'M':
      case 'Hadir':
      case 'Hadir (Ganti Jaga)':
        return 'text-emerald-600 font-medium';
      case 'MT':
      case 'Mᵀ':
        return 'text-emerald-700 font-semibold';
      case 'Hadir (Telat)':
      case 'Hadir (Pulang Cepat)':
        return 'text-amber-600 font-medium';
      case 'Menunggu Persetujuan (Telat)':
        return 'text-rose-500 font-medium';
      case 'Ditolak (Telat)':
      case 'A':
      case 'Alpha':
      case 'Alpa':
        return 'text-red-600 font-semibold';
      case 'C':
      case 'Cuti':
        return 'text-amber-600 font-medium';
      case 'S':
      case 'Sakit':
        return 'text-blue-600 font-medium';
      case 'D':
      case 'Dinas Luar':
        return 'text-purple-600 font-medium';
      case 'I':
      case 'izin':
      case 'Izin':
        return 'text-indigo-600 font-medium';
      case 'P':
        return 'text-rose-500 font-medium animate-pulse';
      default:
        return 'text-slate-500';
    }
  };

  const renderAttendanceCode = (code: string) => {
    if (code === 'MT' || code === 'Mᵀ') {
      return (
        <span className="inline-flex items-start font-semibold text-emerald-700 dark:text-emerald-400">
          M<sup className="text-[9px] font-bold text-amber-600 dark:text-amber-400 leading-none ml-[1px] -top-[0.35em]">T</sup>
        </span>
      );
    }
    return <span className={getStatusColor(code)}>{code}</span>;
  };

  // State for Analisa Data Filter
  const [selectedMonth, setSelectedMonth] = useState(getServerTime().getMonth().toString());
  const [selectedYear, setSelectedYear] = useState(getServerTime().getFullYear().toString());
  
  const filteredAttendance = useMemo(() => {
    return attendanceData.filter(a => {
      const date = parseLocalDate(a.date);
      return date.getMonth().toString() === selectedMonth && date.getFullYear().toString() === selectedYear;
    });
  }, [attendanceData, selectedMonth, selectedYear]);

  const handleApplyFilter = () => {
    // Redundant now, handled by useMemo, but keeping it for button compatibility
  };


  const {
    trenData,
    performaUnitData,
    distribusiStatusData,
    analisaKeterlambatanData,
    earlyBirds,
    frequentLate,
    earlyRunners
  } = useMemo(() => {
    const trenData = dates.map(date => {
      const dayAtt = filteredAttendance.filter(a => a.date === date);
      let hadir = 0;
      let terlambat = 0;
      
      dayAtt.forEach(a => {
        if (a.type === 'in' && a.status !== 'pending_telat' && a.status !== 'Ditolak') {
          const empUnit = employees.find(e => e.nip === a.nip)?.unit;
          if (!isLateCheckInRecord(a, date, empUnit)) {
            hadir++;
          } else {
            terlambat++;
          }
        }
      });
      
      return {
        date: parseLocalDate(date).getDate().toString(),
        hadir,
        terlambat
      };
    });

    // Performa Unit Kerja
    const unitMap: Record<string, { total: number, hadir: number }> = {};
    const expectedWorkDays = dates.filter(d => parseLocalDate(d).getDay() !== 0).length; // Exclude Sundays for a more accurate total
    
    employees.forEach(emp => {
      const unit = emp.unit || 'Lainnya';
      if (!unitMap[unit]) unitMap[unit] = { total: 0, hadir: 0 };
      
      const empAtt = filteredAttendance.filter(a => a.nip === emp.nip && a.type === 'in' && a.status !== 'pending_telat' && a.status !== 'Ditolak');
      unitMap[unit].total += expectedWorkDays;
      unitMap[unit].hadir += empAtt.length;
    });

    const performaUnitData = Object.keys(unitMap).map(unit => ({
      name: unit,
      rate: unitMap[unit].total > 0 ? Math.min(100, Math.round((unitMap[unit].hadir / unitMap[unit].total) * 100)) : 0
    })).sort((a, b) => b.rate - a.rate).slice(0, 7); // Top 7

    // Distribusi Status Kehadiran (Group by Week)
    const weeks = [
      { name: 'Minggu 1', dates: dates.slice(0, 7) },
      { name: 'Minggu 2', dates: dates.slice(7, 14) },
      { name: 'Minggu 3', dates: dates.slice(14, 21) },
      { name: 'Minggu 4', dates: dates.slice(21, 31) }
    ].filter(w => w.dates.length > 0);

    const distribusiStatusData = weeks.map(week => {
      const weekAtt = filteredAttendance.filter(a => week.dates.includes(a.date));
      const totalInWeek = employees.length * week.dates.length;
      const hadir = weekAtt.filter(a => a.type === 'in' && a.status !== 'pending_telat' && a.status !== 'Ditolak').length;
      const cuti = weekAtt.filter(a => a.type === 'Cuti' || a.type === 'cuti').length;
      const sakit = weekAtt.filter(a => a.type === 'sakit' || a.type === 'Sakit').length;
      const dinas = weekAtt.filter(a => a.type === 'izin' || a.type === 'Izin').length;
      
      return {
        week: week.name,
        hadir: totalInWeek > 0 ? Math.round((hadir / totalInWeek) * 100) : 0,
        cuti: totalInWeek > 0 ? Math.round((cuti / totalInWeek) * 100) : 0,
        sakit: totalInWeek > 0 ? Math.round((sakit / totalInWeek) * 100) : 0,
        dinas: totalInWeek > 0 ? Math.round((dinas / totalInWeek) * 100) : 0
      };
    });

    // Analisa Keterlambatan
    const analisaKeterlambatanData = weeks.map(week => {
      let m0_15 = 0, m16_30 = 0, m30_60 = 0, m60plus = 0;

      filteredAttendance.forEach(a => {
        if (week.dates.includes(a.date) && a.type === 'in' && a.status !== 'pending_telat' && a.status !== 'Ditolak') {
          const t = parseTime(a.time || '');
          const empUnit = employees.find(e => e.nip === a.nip)?.unit;
          const shift = getShiftForTime(t, empUnit, a.shift, a.date);
          
          if (isLateCheckInRecord(a, a.date, empUnit)) {
            let lateMinutes = t - shift.start;
            if (lateMinutes < -720) lateMinutes += 1440; // handled midnight cross
            if (lateMinutes < 0) lateMinutes = 0;
            
            if (lateMinutes <= 15) m0_15++;
            else if (lateMinutes <= 30) m16_30++;
            else if (lateMinutes <= 60) m30_60++;
            else m60plus++;
          }
        }
      });

      return {
        week: week.name,
        '0-15m': m0_15,
        '16-30m': m16_30,
        '30-60m': m30_60,
        '>60m': m60plus
      };
    });

    // Early Birds, Frequent Late, Early Runners
    const empStats: Record<string, { name: string, dept: string, inTimes: number[], lateCount: number, earlyOutCount: number }> = {};
    
    employees.forEach(emp => {
      const dept = typeof emp.location === 'object' && emp.location !== null ? emp.location.address || JSON.stringify(emp.location) : emp.location || 'Lainnya';
      empStats[emp.nip] = { name: emp.name, dept, inTimes: [], lateCount: 0, earlyOutCount: 0 };
    });

    filteredAttendance.forEach(a => {
      if (!empStats[a.nip]) return;
      
      const t = parseTime(a.time || '');
      const empUnit = employees.find(e => e.nip === a.nip)?.unit;
      const shift = getShiftForTime(t, empUnit, a.shift, a.date);

      if (a.type === 'in' && a.status !== 'pending_telat' && a.status !== 'Ditolak') {
        empStats[a.nip].inTimes.push(t - shift.start); // store difference for early birds
        if (isLateCheckInRecord(a, a.date, empUnit)) {
          empStats[a.nip].lateCount++;
        }
      } else if (a.type === 'out') {
        // Here we could be checking if t < shift.end
        // But let's handle wrap around logic simply:
        let endT = shift.end;
        if (endT < shift.start) endT += 1440;
        let myT = t;
        if (myT < shift.start) myT += 1440;
        
        if (myT < endT) { 
          empStats[a.nip].earlyOutCount++;
        }
      }
    });

    const earlyBirds = Object.values(empStats)
      .filter(e => e.inTimes.length > 0)
      .map(e => {
        // Average difference from shift start. Negative = early.
        const avgDifference = e.inTimes.reduce((sum, val) => sum + val, 0) / e.inTimes.length;
        // if avgDifference is negative, then say "H-10m" maybe? But let's just sort by most negative.
        return { ...e, avgDifference, time: avgDifference <= 0 ? `-${Math.abs(Math.floor(avgDifference))}m` : `+${Math.floor(avgDifference)}m` };
      })
      .sort((a, b) => a.avgDifference - b.avgDifference)
      .slice(0, 5);

    const frequentLate = Object.values(empStats)
      .filter(e => e.lateCount > 0)
      .sort((a, b) => b.lateCount - a.lateCount)
      .map(e => ({ ...e, count: `${e.lateCount}x` }))
      .slice(0, 5);

    const earlyRunners = Object.values(empStats)
      .filter(e => e.earlyOutCount > 0)
      .sort((a, b) => b.earlyOutCount - a.earlyOutCount)
      .map(e => ({ ...e, count: `${e.earlyOutCount}x` }))
      .slice(0, 5);

    return {
      trenData,
      performaUnitData: performaUnitData.length > 0 ? performaUnitData : [{ name: 'Belum ada data', rate: 0 }],
      distribusiStatusData: distribusiStatusData.length > 0 ? distribusiStatusData : [{ week: 'Minggu 1', hadir: 0, cuti: 0, sakit: 0, dinas: 0 }],
      analisaKeterlambatanData: analisaKeterlambatanData.length > 0 ? analisaKeterlambatanData : [{ week: 'Minggu 1', '0-15m': 0, '16-30m': 0, '30-60m': 0, '>60m': 0 }],
      earlyBirds: earlyBirds.length > 0 ? earlyBirds : [{ name: "Belum ada data", dept: "-", time: "-" }],
      frequentLate: frequentLate.length > 0 ? frequentLate : [{ name: "Belum ada data", dept: "-", count: "0x" }],
      earlyRunners: earlyRunners.length > 0 ? earlyRunners : [{ name: "Belum ada data", dept: "-", count: "0x" }]
    };
  }, [dates, filteredAttendance, employees]);

  // State for Hari Libur
  const [holidays, setHolidays] = useState<{id: string, date: string, name: string}[]>([]);

  useEffect(() => {
    const fetchHolidays = async () => {
      try {
        const response = await fetch('/api/holidays');
        if (response.ok) {
          const data = await response.json();
          setHolidays(data.sort((a: { date: string }, b: { date: string }) => new Date(a.date).getTime() - new Date(b.date).getTime()));
        } else {
          toast.error('Gagal mengambil data hari libur');
        }
      } catch (error) {
        console.error('Failed to fetch holidays:', error);
        toast.error('Terjadi kesalahan jaringan saat mengambil data hari libur');
      }
    };
    fetchHolidays();
  }, []);

  const [isAddHolidayOpen, setIsAddHolidayOpen] = useState(false);
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [newHolidayDate, setNewHolidayDate] = useState("");
  const [newHolidayName, setNewHolidayName] = useState("");

  const handleAddHoliday = async () => {
    if (newHolidayDate && newHolidayName) {
      const newHoliday = { date: newHolidayDate, name: newHolidayName };
      try {
        const response = await fetch('/api/holidays', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(newHoliday)
        });
        if (response.ok) {
          const refreshRes = await fetch('/api/holidays');
          if (refreshRes.ok) {
              const data = await refreshRes.json();
              setHolidays(data.sort((a: { date: string }, b: { date: string }) => new Date(a.date).getTime() - new Date(b.date).getTime()));
          }
          setNewHolidayDate("");
          setNewHolidayName("");
          setIsAddHolidayOpen(false);
        }
      } catch (error) {
        console.error('Error saving holiday:', error);
      }
    }
  };

  const handleDeleteHoliday = async (id: string) => {
    try {
      const response = await fetch(`/api/holidays/${id}`, { method: 'DELETE' });
      if (response.ok) {
        setHolidays(holidays.filter(h => h.id !== id));
      }
    } catch (error) {
      console.error('Error deleting holiday:', error);
    }
  };

  const handleDownloadTemplate = () => {
    // Create a simple CSV content for the template
    const csvContent = "data:text/csv;charset=utf-8,Tanggal (YYYY-MM-DD),Keterangan\n2026-01-01,Tahun Baru Masehi\n2026-08-17,Hari Kemerdekaan RI";
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement("a");
    link.setAttribute("href", encodedUri);
    link.setAttribute("download", "template_hari_libur.csv");
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // State for Pengumuman
  const [announcements, setAnnouncements] = useState<{id: string, title: string, content: string, date: string, expiryDate: string, isActive: boolean}[]>([]);
  const [isAddAnnouncementOpen, setIsAddAnnouncementOpen] = useState(false);
  const [newAnnouncementTitle, setNewAnnouncementTitle] = useState("");
  const [newAnnouncementContent, setNewAnnouncementContent] = useState("");
  const [newAnnouncementExpiry, setNewAnnouncementExpiry] = useState("");

  const fetchAnnouncements = async () => {
    try {
      const res = await fetch('/api/announcements');
      if (res.ok) {
        const data = await res.json();
        setAnnouncements(data);
      }
    } catch (e) {
      console.error(e);
    }
  };

  useEffect(() => {
    fetchAnnouncements();
  }, []);

  const handleAddAnnouncement = async () => {
    if (newAnnouncementTitle && newAnnouncementContent && newAnnouncementExpiry) {
      const newAnn = {
        id: Date.now().toString(),
        title: newAnnouncementTitle,
        content: newAnnouncementContent,
        date: getServerTime().toISOString().split('T')[0],
        expiryDate: newAnnouncementExpiry,
        isActive: true
      };
      setAnnouncements([newAnn, ...announcements]); // Optimistic update
      
      try {
        await fetch('/api/announcements', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(newAnn)
        });
        fetchAnnouncements();
      } catch(e) {
        console.error(e);
      }

      setNewAnnouncementTitle("");
      setNewAnnouncementContent("");
      setNewAnnouncementExpiry("");
      setIsAddAnnouncementOpen(false);
    }
  };

  const handleDeleteAnnouncement = async (id: string) => {
    setAnnouncements(announcements.filter(a => a.id !== id)); // optimistically delete
    try {
      await fetch(`/api/announcements/${id}`, { method: 'DELETE' });
    } catch (e) {
      console.error('Failed to delete announcement', e);
    }
  };

  const handleToggleAnnouncementStatus = async (id: string) => {
    const ann = announcements.find(a => a.id === id);
    if (!ann) return;
    const newStatus = !ann.isActive;
    
    setAnnouncements(announcements.map(a => a.id === id ? { ...a, isActive: newStatus } : a)); // optimistically toggle
    
    try {
      await fetch(`/api/announcements/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isActive: newStatus })
      });
    } catch (e) {
      console.error('Failed to update announcement', e);
    }
  };

  const pendingRequests = useMemo(() => {
    return attendanceData.filter(a => a.status === 'pending' || a.status === 'pending_telat');
  }, [attendanceData]);

  const handleApproveLeave = async (id: string, type: string, currentStatus?: string) => {
    let finalStatus = 'Hadir'; // fallback
    if (currentStatus === 'pending_telat' || type === 'in') {
      finalStatus = 'Hadir (Telat)';
    } else if (type === 'izin') finalStatus = 'izin';
    else if (type === 'sakit') finalStatus = 'Sakit';
    else if (type === 'Cuti' || type === 'cuti') finalStatus = 'Cuti';
    else if (type === 'dinas_luar') finalStatus = 'Dinas Luar';
    
    try {
      const response = await fetch(`/api/attendance/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: finalStatus })
      });
      if (response.ok) {
        toast.success('Permintaan disetujui');
        // Refresh attendance data
        fetchAttendance();
      }
    } catch (error) {
      toast.error('Gagal menyetujui permintaan');
    }
  };

  const handleRejectLeave = async (id: string) => {
    try {
      const response = await fetch(`/api/attendance/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'Ditolak' })
      });
      if (response.ok) {
        toast.success('Permintaan ditolak');
        // Refresh attendance data
        fetchAttendance();
      }
    } catch (error) {
      toast.error('Gagal menolak permintaan');
    }
  };

  const addSignature = (worksheet: ExcelJS.Worksheet, startRow: number, colIndex: number) => {
    worksheet.getCell(startRow + 2, colIndex).value = `Kepala ${puskesmasName}`;
    worksheet.getCell(startRow + 2, colIndex).alignment = { horizontal: 'center' };
    
    worksheet.getCell(startRow + 6, colIndex).value = `(${pimpinanName})`;
    worksheet.getCell(startRow + 6, colIndex).alignment = { horizontal: 'center' };
  };

  const handleDownloadHarian = async () => {
    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('Absensi Harian');

    // Add Title
    worksheet.mergeCells('A1:H1');
    worksheet.getCell('A1').value = `Data Absensi Harian (${selectedHarianDate}) - ${puskesmasName}`;
    worksheet.getCell('A1').font = { size: 14, bold: true };
    worksheet.getCell('A1').alignment = { horizontal: 'center' };

    // Add Headers
    worksheet.getRow(3).values = ['Nama Karyawan', 'NIP', 'Kantor', 'Shift', 'Status', 'Jam Masuk', 'Jam Keluar', 'Keterangan'];
    worksheet.getRow(3).font = { bold: true };

    // Add Data
    displayHarian.forEach((row) => {
      worksheet.addRow([row.nama, row.nip, row.kantor, row.shift, row.status, row.jamMasuk, row.jamKeluar, row.keterangan]);
    });

    // Add Signature
    const lastRow = worksheet.lastRow ? worksheet.lastRow.number : 3;
    addSignature(worksheet, lastRow, 6); // Signature on the 6th column (Jam Masuk)

    // Adjust column widths
    worksheet.columns.forEach(column => {
      column.width = 15;
    });
    worksheet.getColumn(1).width = 25; // Nama Karyawan

    // Generate and download file
    const buffer = await workbook.xlsx.writeBuffer();
    const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Absensi_Harian_${selectedHarianDate}.xlsx`;
    a.click();
    window.URL.revokeObjectURL(url);
  };

  const getExcelColLetter = (colNumber: number) => {
    let letter = '';
    let num = colNumber;
    while (num > 0) {
      const rem = (num - 1) % 26;
      letter = String.fromCharCode(65 + rem) + letter;
      num = Math.floor((num - 1) / 26);
    }
    return letter;
  };

  const handleDownloadBulanan = async () => {
    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('Absensi Bulanan');

    const dayNamesId = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
    const holidaySet = new Set(holidays.map(h => h.date));
    const fixedLeftCols = 4; // NO, Nama Karyawan, NIP, Total Jam Kerja
    const dateStartCol = fixedLeftCols + 1;
    const dateEndCol = fixedLeftCols + dates.length;
    const summaryHeaders = [
      { label: 'SAKIT (S)', fill: 'FFD9D9D9', text: 'FF000000' },
      { label: 'CUTI (C)', fill: 'FFBFDBFE', text: 'FF000000' },
      { label: 'IZIN (I)', fill: 'FFFFFF00', text: 'FF000000' },
      { label: 'ALPHA (A)', fill: 'FFFF4D4D', text: 'FFFFFFFF' },
      { label: 'DINAS LUAR (D)', fill: 'FFFF7F27', text: 'FF000000' },
      { label: 'MASUK (M)', fill: 'FF22C55E', text: 'FF000000' },
      { label: 'Hadir Telat (T)', fill: 'FF92D050', text: 'FF000000' },
      { label: 'JUMLAH KEHADIRAN', fill: 'FFE0F2FE', text: 'FF000000' }
    ];
    const totalCols = dateEndCol + summaryHeaders.length;
    const thinBorder: Partial<ExcelJS.Borders> = {
      top: { style: 'thin', color: { argb: 'FF334155' } },
      left: { style: 'thin', color: { argb: 'FF334155' } },
      bottom: { style: 'thin', color: { argb: 'FF334155' } },
      right: { style: 'thin', color: { argb: 'FF334155' } }
    };

    // Title & Period
    worksheet.mergeCells(1, 1, 1, totalCols);
    const titleCell = worksheet.getCell(1, 1);
    titleCell.value = `REKAP ABSENSI KARYAWAN ${puskesmasName.toUpperCase()}`;
    titleCell.font = { size: 14, bold: true };
    titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
    worksheet.getRow(1).height = 24;

    worksheet.mergeCells(2, 1, 2, totalCols);
    const periodCell = worksheet.getCell(2, 1);
    periodCell.value = `PERIODE ${startDate} s/d ${endDate}`;
    periodCell.font = { size: 11, bold: true };
    periodCell.alignment = { horizontal: 'center', vertical: 'middle' };
    worksheet.getRow(2).height = 20;

    // Header Rows (rows 3-5)
    worksheet.mergeCells(3, 1, 5, 1);
    worksheet.mergeCells(3, 2, 5, 2);
    worksheet.mergeCells(3, 3, 5, 3);
    worksheet.mergeCells(3, 4, 5, 4);
    const leftLabels = ['NO', 'NAMA KARYAWAN', 'NIP / NIK', 'TOTAL JAM KERJA'];
    leftLabels.forEach((lbl, idx) => {
      const cell = worksheet.getCell(3, idx + 1);
      cell.value = lbl;
      cell.font = { bold: true, size: 10 };
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDCFCE7' } };
    });

    if (dates.length > 0) {
      worksheet.mergeCells(3, dateStartCol, 3, dateEndCol);
      const hariHeader = worksheet.getCell(3, dateStartCol);
      hariHeader.value = 'HARI / TANGGAL';
      hariHeader.font = { bold: true, size: 11 };
      hariHeader.alignment = { horizontal: 'center', vertical: 'middle' };
      hariHeader.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF00B0F0' } };

      dates.forEach((dateStr, idx) => {
        const colIdx = dateStartCol + idx;
        const d = parseLocalDate(dateStr);
        const isSunday = d.getDay() === 0;
        const isHoliday = holidaySet.has(dateStr);
        const hdrBg = isSunday || isHoliday ? 'FFFCA5A5' : 'FF00B0F0';

        const dayCell = worksheet.getCell(4, colIdx);
        dayCell.value = dayNamesId[d.getDay()];
        dayCell.font = { bold: true, size: 9 };
        dayCell.alignment = { horizontal: 'center', vertical: 'middle', textRotation: 90 };
        dayCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: hdrBg } };

        const dateCell = worksheet.getCell(5, colIdx);
        dateCell.value = d.getDate();
        dateCell.font = { bold: true, size: 10 };
        dateCell.alignment = { horizontal: 'center', vertical: 'middle' };
        dateCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: hdrBg } };
      });
    }

    summaryHeaders.forEach((sh, idx) => {
      const colIdx = dateEndCol + 1 + idx;
      worksheet.mergeCells(3, colIdx, 5, colIdx);
      const cell = worksheet.getCell(3, colIdx);
      cell.value = sh.label;
      cell.font = { bold: true, size: 9, color: { argb: sh.text } };
      cell.alignment = { horizontal: 'center', vertical: 'middle', textRotation: 90, wrapText: true };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: sh.fill } };
    });

    worksheet.getRow(3).height = 22;
    worksheet.getRow(4).height = 56;
    worksheet.getRow(5).height = 22;

    for (let r = 3; r <= 5; r++) {
      for (let c = 1; c <= totalCols; c++) {
        worksheet.getCell(r, c).border = thinBorder;
      }
    }

    const startDateColLetter = getExcelColLetter(dateStartCol);
    const endDateColLetter = getExcelColLetter(dateEndCol);

    // Data rows starting at row 6
    displayBulanan.forEach((emp, empIdx) => {
      const rowNum = 6 + empIdx;
      const row = worksheet.getRow(rowNum);
      row.height = 19;

      const noCell = row.getCell(1);
      noCell.value = empIdx + 1;
      noCell.alignment = { horizontal: 'center', vertical: 'middle' };
      noCell.border = thinBorder;

      const nameCell = row.getCell(2);
      nameCell.value = emp.nama;
      nameCell.alignment = { horizontal: 'left', vertical: 'middle' };
      nameCell.border = thinBorder;

      const nipCell = row.getCell(3);
      nipCell.value = emp.nip;
      nipCell.numFmt = '@';
      nipCell.alignment = { horizontal: 'center', vertical: 'middle' };
      nipCell.border = thinBorder;

      const hoursCell = row.getCell(4);
      hoursCell.value = emp.totalHours;
      hoursCell.alignment = { horizontal: 'center', vertical: 'middle' };
      hoursCell.border = thinBorder;

      dates.forEach((date, dIdx) => {
        const colIdx = dateStartCol + dIdx;
        const cell = row.getCell(colIdx);
        const attInfo = emp.attendance[date as keyof typeof emp.attendance];
        const code = typeof attInfo === 'string' ? (attInfo || '-') : (attInfo?.code || '-');
        const onlyIn = typeof attInfo === 'object' && attInfo !== null ? Boolean(attInfo.onlyIn) : false;

        if (code === 'MT' || code === 'Mᵀ') {
          cell.value = {
            richText: [
              { text: 'M', font: { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF000000' } } },
              { text: 'T', font: { name: 'Calibri', size: 8, bold: true, vertAlign: 'superscript', color: { argb: 'FF9A3412' } } }
            ]
          };
          cell.fill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: onlyIn ? 'FFFEF08A' : 'FFA3E635' }
          };
        } else {
          cell.value = code;
          let fillArgb = 'FFFECACA'; // '-' default soft red
          let fontArgb = 'FF000000';
          if (code === 'M') {
            fillArgb = onlyIn ? 'FFFEF08A' : 'FF4ADE80';
          } else if (code === 'D') {
            fillArgb = 'FF60A5FA';
          } else if (code === 'I') {
            fillArgb = 'FFFDE047';
          } else if (code === 'S') {
            fillArgb = 'FFF0ABFC';
          } else if (code === 'C') {
            fillArgb = 'FFCBD5E1';
          } else if (code === 'A') {
            fillArgb = 'FFFF4D4D';
            fontArgb = 'FFFFFFFF';
          } else if (code === 'P') {
            fillArgb = 'FFFED7AA';
          }
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fillArgb } };
          cell.font = { bold: true, size: 10, color: { argb: fontArgb } };
        }
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
        cell.border = thinBorder;
      });

      const rangeRef = `${startDateColLetter}${rowNum}:${endDateColLetter}${rowNum}`;
      const summaryValues: Array<ExcelJS.CellValue> = dates.length > 0
        ? [
            { formula: `COUNTIF(${rangeRef},"S")`, result: emp.counts.S },
            { formula: `COUNTIF(${rangeRef},"C")`, result: emp.counts.C },
            { formula: `COUNTIF(${rangeRef},"I")`, result: emp.counts.I },
            { formula: `COUNTIF(${rangeRef},"A")`, result: emp.counts.A },
            { formula: `COUNTIF(${rangeRef},"D")`, result: emp.counts.D },
            { formula: `COUNTIF(${rangeRef},"M")+COUNTIF(${rangeRef},"MT")`, result: emp.counts.M },
            { formula: `COUNTIF(${rangeRef},"MT")`, result: emp.counts.T },
            emp.counts.jumlahKehadiran
          ]
        : [0, 0, 0, 0, 0, 0, 0, 0];

      summaryValues.forEach((val, sIdx) => {
        const cell = row.getCell(dateEndCol + 1 + sIdx);
        cell.value = val;
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
        cell.font = { bold: sIdx >= 5, size: 10 };
        cell.border = thinBorder;
        if (sIdx === 7) {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF0F9FF' } };
        }
      });
    });

    // Legend
    const lastRow = Math.max(5, 5 + displayBulanan.length);
    worksheet.getCell(lastRow + 2, 1).value = 'Keterangan:';
    worksheet.getCell(lastRow + 2, 1).font = { bold: true };
    worksheet.getCell(lastRow + 3, 1).value = 'M = Masuk / Hadir Tepat Waktu';
    worksheet.getCell(lastRow + 4, 1).value = 'Mᵀ = Hadir Telat (ikut dihitung pada kolom Masuk (M) dan juga dihitung tersendiri pada kolom Hadir Telat (T))';
    worksheet.getCell(lastRow + 5, 1).value = 'S = Sakit';
    worksheet.getCell(lastRow + 6, 1).value = 'C = Cuti';
    worksheet.getCell(lastRow + 7, 1).value = 'I = Izin';
    worksheet.getCell(lastRow + 8, 1).value = 'A = Alpha';
    worksheet.getCell(lastRow + 9, 1).value = 'D = Dinas Luar';
    worksheet.getCell(lastRow + 10, 1).value = 'P = Menunggu Persetujuan';
    worksheet.getCell(lastRow + 11, 1).value = 'Jumlah Kehadiran = Masuk (M + Mᵀ) + Dinas Luar (D) + Sakit (S), dengan ketentuan S atau D berturut-turut lebih dari 3 hari hanya dihitung maksimal 3 hari (hari ke-4 dst. dianggap tidak hadir).';

    // Signature
    const signatureCol = Math.max(dateStartCol, totalCols - 5);
    addSignature(worksheet, lastRow, signatureCol);

    // Column widths
    worksheet.getColumn(1).width = 5;  // NO
    worksheet.getColumn(2).width = 30; // Nama Karyawan
    worksheet.getColumn(3).width = 20; // NIP
    worksheet.getColumn(4).width = 14; // Total Jam Kerja
    for (let i = dateStartCol; i <= dateEndCol; i++) {
      worksheet.getColumn(i).width = 4.2;
    }
    for (let i = dateEndCol + 1; i <= totalCols; i++) {
      worksheet.getColumn(i).width = i === totalCols ? 7 : 5.2;
    }

    // Generate and download file
    const buffer = await workbook.xlsx.writeBuffer();
    const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Absensi_Bulanan_${startDate}_${endDate}.xlsx`;
    a.click();
    window.URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Manajemen Absensi</h1>
          <p className="text-sm text-slate-500">Kelola data absensi, persetujuan izin, dan hari libur.</p>
        </div>
        <Button 
          variant="outline" 
          size="sm" 
          className="flex items-center gap-2"
          onClick={() => {
            fetchAttendance();
            fetchHarianAttendance(harianDate);
          }}
        >
          <RefreshCw className="h-4 w-4" />
          Perbarui Data
        </Button>
      </div>

      <Tabs value={currentTab} onValueChange={handleTabChange} className="space-y-4">
        <TabsList className="hidden">
          <TabsTrigger value="harian">Harian</TabsTrigger>
          <TabsTrigger value="bulanan">Bulanan</TabsTrigger>
          <TabsTrigger value="analisa">Analisa Data</TabsTrigger>
          <TabsTrigger value="persetujuan" className="relative">
            Persetujuan
            {pendingRequests.length > 0 && (
              <span className="absolute -top-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full bg-rose-500 text-[10px] text-white">
                {pendingRequests.length}
              </span>
            )}
          </TabsTrigger>
          <TabsTrigger value="holidays">Hari Libur</TabsTrigger>
          <TabsTrigger value="pengumuman">Pengumuman</TabsTrigger>
          <TabsTrigger value="kegiatan">Senam &amp; Apel</TabsTrigger>
        </TabsList>
        <TabsContent value="harian" className="space-y-4">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle>Data Absensi Harian</CardTitle>
              <Button variant="outline" className="flex items-center gap-2" onClick={handleDownloadHarian}>
                <Download className="h-4 w-4" />
                Ekspor Excel
              </Button>
            </CardHeader>
            <CardContent>
              <div className="flex flex-col sm:flex-row flex-wrap gap-3 mb-4 items-stretch sm:items-center">
                <Input
                  type="date"
                  value={harianDate}
                  onChange={(e) => setHarianDate(e.target.value)}
                  className="w-full sm:w-auto"
                />
                <Select value={harianSelectedNip} onValueChange={setHarianSelectedNip}>
                  <SelectTrigger className="w-full sm:w-64">
                    <SelectValue placeholder="Semua Karyawan">
                      {harianSelectedNip === 'all'
                        ? 'Semua Karyawan'
                        : (() => {
                            const selectedEmp = employees.find(e => String(e.nip) === String(harianSelectedNip));
                            return selectedEmp ? `${selectedEmp.name} (${selectedEmp.nip})` : harianSelectedNip;
                          })()}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Semua Karyawan</SelectItem>
                    {[...employees]
                      .sort((a, b) => a.name.localeCompare(b.name))
                      .map((emp) => (
                        <SelectItem key={emp.nip} value={emp.nip}>
                          {emp.name} ({emp.nip})
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
                <Input
                  placeholder="Cari Nama Karyawan / NIP..."
                  value={harianSearch}
                  onChange={(e) => setHarianSearch(e.target.value)}
                  className="w-full sm:max-w-sm"
                />
                {(harianSearch || harianSelectedNip !== 'all' || harianDate !== format(today, 'yyyy-MM-dd')) && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setHarianDate(format(today, 'yyyy-MM-dd'));
                      setHarianSelectedNip('all');
                      setHarianSearch('');
                    }}
                  >
                    Reset Filter
                  </Button>
                )}
              </div>
              <div className="rounded-md border overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Nama Karyawan</TableHead>
                      <TableHead>NIP</TableHead>
                      <TableHead>Kantor</TableHead>
                      <TableHead>Shift</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>Jam Masuk</TableHead>
                      <TableHead>Jam Keluar</TableHead>
                      <TableHead>Keterangan</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {isLoadingHarian ? (
                      <TableRow>
                        <TableCell colSpan={8} className="text-center py-8 text-slate-500">
                          Memuat data absensi tanggal {selectedHarianDate}...
                        </TableCell>
                      </TableRow>
                    ) : displayHarian.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={8} className="text-center py-8 text-slate-500">
                          Tidak ada data absensi untuk tanggal {selectedHarianDate}
                          {(harianSearch || harianSelectedNip !== 'all') ? ' sesuai filter karyawan yang dipilih.' : '.'}
                        </TableCell>
                      </TableRow>
                    ) : (
                      displayHarian.map((row, idx) => (
                        <TableRow key={`${row.nip}-${idx}`}>
                          <TableCell className="font-medium">{row.nama}</TableCell>
                          <TableCell>{row.nip}</TableCell>
                          <TableCell>{row.kantor}</TableCell>
                          <TableCell>{row.shift}</TableCell>
                          <TableCell><span className={getStatusColor(row.status === "Hadir" ? "M" : row.status)}>{row.status}</span></TableCell>
                          <TableCell>{row.jamMasuk}</TableCell>
                          <TableCell>{row.jamKeluar}</TableCell>
                          <TableCell>{row.keterangan}</TableCell>
                        </TableRow>
                      ))
                    )}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="bulanan" className="space-y-4">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle>Data Absensi Bulanan</CardTitle>
              <Button variant="outline" className="flex items-center gap-2" onClick={handleDownloadBulanan}>
                <Download className="h-4 w-4" />
                Ekspor Excel
              </Button>
            </CardHeader>
            <CardContent>
              <div className="flex flex-col sm:flex-row gap-4 mb-4 items-end">
                <div className="space-y-1">
                  <label className="text-sm font-medium text-slate-700">Tanggal Awal</label>
                  <Input 
                    type="date" 
                    value={startDate} 
                    onChange={(e) => setStartDate(e.target.value)}
                    className="w-auto" 
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-sm font-medium text-slate-700">Tanggal Akhir</label>
                  <Input 
                    type="date" 
                    value={endDate} 
                    onChange={(e) => setEndDate(e.target.value)}
                    className="w-auto" 
                  />
                </div>
                <Button onClick={fetchAttendance} className="flex items-center gap-2">
                  <Search className="h-4 w-4" />
                  Tampilkan
                </Button>
              </div>
              
              <div className="rounded-md border overflow-x-auto relative">
                <Table className="min-w-max">
                  <TableHeader>
                    <TableRow>
                      <TableHead className="sticky left-0 bg-slate-50 z-20 border-r w-[200px] min-w-[200px] max-w-[200px]">Nama Karyawan</TableHead>
                      <TableHead className="sticky left-[200px] bg-slate-50 z-20 border-r w-[155px] min-w-[155px] max-w-[155px]">NIP</TableHead>
                      <TableHead className="sticky left-[355px] bg-slate-50 z-20 border-r w-[110px] min-w-[110px] max-w-[110px]">Total Jam Kerja</TableHead>
                      {dates.map(date => {
                        const d = parseLocalDate(date);
                        return (
                          <TableHead key={date} className={`text-center px-2 min-w-[40px] border-r ${d.getDay() === 0 ? 'bg-red-50 text-red-600' : ''}`}>
                            {d.getDate()}
                          </TableHead>
                        );
                      })}
                      <TableHead className="text-center px-2 min-w-[68px] border-r bg-slate-200 text-slate-900 font-semibold text-xs leading-tight">Sakit<br />(S)</TableHead>
                      <TableHead className="text-center px-2 min-w-[68px] border-r bg-blue-100 text-blue-900 font-semibold text-xs leading-tight">Cuti<br />(C)</TableHead>
                      <TableHead className="text-center px-2 min-w-[68px] border-r bg-yellow-200 text-yellow-900 font-semibold text-xs leading-tight">Izin<br />(I)</TableHead>
                      <TableHead className="text-center px-2 min-w-[68px] border-r bg-red-200 text-red-900 font-semibold text-xs leading-tight">Alpha<br />(A)</TableHead>
                      <TableHead className="text-center px-2 min-w-[74px] border-r bg-orange-200 text-orange-900 font-semibold text-xs leading-tight">Dinas Luar<br />(D)</TableHead>
                      <TableHead className="text-center px-2 min-w-[68px] border-r bg-emerald-200 text-emerald-900 font-semibold text-xs leading-tight">Masuk<br />(M)</TableHead>
                      <TableHead className="text-center px-2 min-w-[76px] border-r bg-lime-200 text-lime-900 font-semibold text-xs leading-tight">Hadir Telat<br />(T)</TableHead>
                      <TableHead className="text-center px-2 min-w-[92px] bg-sky-100 text-sky-900 font-semibold text-xs leading-tight">Jumlah<br />Kehadiran</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {displayBulanan.map(emp => {
                      const hasCapNotice = emp.counts.excessS > 0 || emp.counts.excessD > 0;
                      const capParts: string[] = [];
                      if (emp.counts.excessS > 0) capParts.push(`Sakit dihitung ${emp.counts.countedS}/${emp.counts.S} (${emp.counts.excessS} hari >3 berturut-turut tidak dihitung)`);
                      if (emp.counts.excessD > 0) capParts.push(`Dinas Luar dihitung ${emp.counts.countedD}/${emp.counts.D} (${emp.counts.excessD} hari >3 berturut-turut tidak dihitung)`);
                      return (
                        <TableRow key={emp.nip}>
                          <TableCell className="sticky left-0 bg-white z-10 border-r font-medium w-[200px] min-w-[200px] max-w-[200px] truncate shadow-[2px_0_5px_-2px_rgba(0,0,0,0.06)]" title={emp.nama}>{emp.nama}</TableCell>
                          <TableCell className="sticky left-[200px] bg-white z-10 border-r w-[155px] min-w-[155px] max-w-[155px] truncate shadow-[2px_0_5px_-2px_rgba(0,0,0,0.06)]" title={emp.nip}>{emp.nip}</TableCell>
                          <TableCell className="sticky left-[355px] bg-white z-10 border-r w-[110px] min-w-[110px] max-w-[110px] shadow-[2px_0_5px_-2px_rgba(0,0,0,0.06)]">{emp.totalHours}</TableCell>
                          {dates.map(date => {
                            let attInfo = emp.attendance[date as keyof typeof emp.attendance];
                            if (typeof attInfo === 'string') {
                              attInfo = { code: attInfo, hours: 0, onlyIn: false, bgColor: '', isCappedOut: false };
                            } else if (!attInfo) {
                              attInfo = { code: '-', hours: 0, onlyIn: false, bgColor: '', isCappedOut: false };
                            }
                            const { code, bgColor, onlyIn, isCappedOut } = attInfo;
                            const cellTitle = code === 'MT'
                              ? 'Hadir Telat'
                              : isCappedOut
                                ? `${code === 'S' ? 'Sakit' : 'Dinas Luar'} (>3 hari berturut-turut, tidak dihitung hadir)`
                                : undefined;
                            return (
                              <TableCell
                                key={date}
                                title={cellTitle}
                                className={`text-center px-2 border-r ${bgColor || ''} ${onlyIn ? 'bg-yellow-100 dark:bg-yellow-900/30' : ''} ${isCappedOut ? 'bg-red-50/70' : ''}`}
                              >
                                {renderAttendanceCode(code)}
                              </TableCell>
                            );
                          })}
                          <TableCell className="text-center border-r font-medium bg-slate-50/70">{emp.counts.S}</TableCell>
                          <TableCell className="text-center border-r font-medium bg-blue-50/50">{emp.counts.C}</TableCell>
                          <TableCell className="text-center border-r font-medium bg-yellow-50/50">{emp.counts.I}</TableCell>
                          <TableCell className="text-center border-r font-medium text-red-600 bg-red-50/50">{emp.counts.A}</TableCell>
                          <TableCell className="text-center border-r font-medium bg-orange-50/50">{emp.counts.D}</TableCell>
                          <TableCell className="text-center border-r font-semibold text-emerald-700 bg-emerald-50/50">{emp.counts.M}</TableCell>
                          <TableCell className="text-center border-r font-semibold text-amber-700 bg-lime-50/60">{emp.counts.T}</TableCell>
                          <TableCell
                            className="text-center font-bold text-sky-900 bg-sky-50/70"
                            title={hasCapNotice ? capParts.join(' • ') : `Masuk (${emp.counts.M}) + D (${emp.counts.countedD}) + S (${emp.counts.countedS})`}
                          >
                            {emp.counts.jumlahKehadiran}
                            {hasCapNotice && <span className="text-red-500 text-[10px] ml-0.5">*</span>}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
              <div className="mt-4 flex flex-wrap gap-4 text-sm text-slate-500">
                <span className="flex items-center gap-1"><span className="font-bold text-emerald-600">M</span> = Masuk/Hadir</span>
                <span className="flex items-center gap-1">{renderAttendanceCode('MT')} = Hadir Telat</span>
                <span className="flex items-center gap-1"><span className="font-bold text-amber-600">C</span> = Cuti</span>
                <span className="flex items-center gap-1"><span className="font-bold text-blue-600">S</span> = Sakit</span>
                <span className="flex items-center gap-1"><span className="font-bold text-indigo-600">I</span> = Izin Pribadi</span>
                <span className="flex items-center gap-1"><span className="font-bold text-red-600">A</span> = Alpha</span>
                <span className="flex items-center gap-1"><span className="font-bold text-purple-600">D</span> = Dinas Luar</span>
                <span className="flex items-center gap-1"><span className="font-bold text-rose-500">P</span> = Menunggu Persetujuan</span>
              </div>
              <p className="mt-2 text-xs text-slate-500">
                * <strong>Jumlah Kehadiran</strong> = Masuk (M + M<sup>T</sup>) + Dinas Luar (D) + Sakit (S), dengan ketentuan Dinas Luar atau Sakit lebih dari 3 hari berturut-turut hanya dihitung maksimal 3 hari (hari ke-4 dst. dianggap tidak hadir).
              </p>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="analisa" className="space-y-4">
          <div className="flex flex-col md:flex-row gap-6">
            {/* Left Sidebar: Filters */}
            <div className="w-full md:w-64 space-y-4">
              <Card>
                <CardHeader>
                  <CardTitle className="text-lg">Filter Data</CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="space-y-2">
                    <Label>Bulan</Label>
                    <Select value={selectedMonth} onValueChange={setSelectedMonth}>
                      <SelectTrigger>
                        <SelectValue placeholder="Pilih Bulan" />
                      </SelectTrigger>
                      <SelectContent>
                        {['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'].map((month, idx) => (
                          <SelectItem key={idx} value={idx.toString()}>{month}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-2">
                    <Label>Tahun</Label>
                    <Select value={selectedYear} onValueChange={setSelectedYear}>
                      <SelectTrigger>
                        <SelectValue placeholder="Pilih Tahun" />
                      </SelectTrigger>
                      <SelectContent>
                        {[2024, 2025, 2026].map((year) => (
                          <SelectItem key={year} value={year.toString()}>{year}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <Button className="w-full" onClick={handleApplyFilter}>Terapkan Filter</Button>
                </CardContent>
              </Card>
            </div>

            {/* Main Content: Dashboard */}
            <div className="flex-1 space-y-6">
              {/* Top Row: Summary Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <Card className="bg-gradient-to-br from-blue-50 to-white border-blue-100">
                  <CardContent className="p-6">
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-sm font-medium text-blue-600 mb-1">Total Karyawan Aktif</p>
                        <h3 className="text-3xl font-bold text-slate-900">{employees.length}</h3>
                      </div>
                      <div className="h-12 w-12 bg-blue-100 rounded-full flex items-center justify-center text-blue-600">
                        <Users className="h-6 w-6" />
                      </div>
                    </div>
                  </CardContent>
                </Card>
                <Card className="bg-gradient-to-br from-emerald-50 to-white border-emerald-100">
                  <CardContent className="p-6">
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-sm font-medium text-emerald-600 mb-1">Tingkat Kehadiran</p>
                        <h3 className="text-3xl font-bold text-slate-900">{employees.length > 0 ? ((filteredAttendance.filter(a => a.type === 'in').length / (employees.length * 20)) * 100).toFixed(1) : 0}%</h3>
                      </div>
                      <div className="h-12 w-12 bg-emerald-100 rounded-full flex items-center justify-center text-emerald-600">
                        <TrendingUp className="h-6 w-6" />
                      </div>
                    </div>
                  </CardContent>
                </Card>
                <Card className="bg-gradient-to-br from-rose-50 to-white border-rose-100">
                  <CardContent className="p-6">
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-sm font-medium text-rose-600 mb-1">Tingkat Keterlambatan</p>
                        <h3 className="text-3xl font-bold text-slate-900">{filteredAttendance.filter(a => a.type === 'in').length > 0 ? ((filteredAttendance.filter(a => a.type === 'in' && a.time > '08:00').length / filteredAttendance.filter(a => a.type === 'in').length) * 100).toFixed(1) : 0}%</h3>
                      </div>
                      <div className="h-12 w-12 bg-rose-100 rounded-full flex items-center justify-center text-rose-600">
                        <Clock className="h-6 w-6" />
                      </div>
                    </div>
                  </CardContent>
                </Card>
                <Card className="bg-gradient-to-br from-amber-50 to-white border-amber-100">
                  <CardContent className="p-6">
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-sm font-medium text-amber-600 mb-1">Rata-rata Hadir Harian</p>
                        <h3 className="text-3xl font-bold text-slate-900">{Math.round(filteredAttendance.filter(a => a.type === 'in').length / 30)} <span className="text-sm font-normal text-slate-500">Org/Hari</span></h3>
                      </div>
                      <div className="h-12 w-12 bg-amber-100 rounded-full flex items-center justify-center text-amber-600">
                        <CalendarDays className="h-6 w-6" />
                      </div>
                    </div>
                  </CardContent>
                </Card>
              </div>

              {/* Middle Row 1: Charts */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <Card>
                  <CardHeader>
                    <CardTitle className="text-base">Tren Absensi (Hadir & Terlambat)</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="h-[300px] w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <AreaChart data={trenData}>
                          <defs>
                            <linearGradient id="colorHadir" x1="0" y1="0" x2="0" y2="1">
                              <stop offset="5%" stopColor="#10b981" stopOpacity={0.3}/>
                              <stop offset="95%" stopColor="#10b981" stopOpacity={0}/>
                            </linearGradient>
                            <linearGradient id="colorTerlambat" x1="0" y1="0" x2="0" y2="1">
                              <stop offset="5%" stopColor="#f43f5e" stopOpacity={0.3}/>
                              <stop offset="95%" stopColor="#f43f5e" stopOpacity={0}/>
                            </linearGradient>
                          </defs>
                          <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                          <XAxis dataKey="date" stroke="#64748b" fontSize={12} tickLine={false} axisLine={false} />
                          <YAxis stroke="#64748b" fontSize={12} tickLine={false} axisLine={false} />
                          <Tooltip contentStyle={{ borderRadius: '8px', border: 'none', boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)' }} />
                          <Legend iconType="circle" wrapperStyle={{ fontSize: '12px' }} />
                          <Area type="monotone" dataKey="hadir" name="Hadir Tepat Waktu" stroke="#10b981" strokeWidth={3} fillOpacity={1} fill="url(#colorHadir)" />
                          <Area type="monotone" dataKey="terlambat" name="Terlambat" stroke="#f43f5e" strokeWidth={3} fillOpacity={1} fill="url(#colorTerlambat)" />
                        </AreaChart>
                      </ResponsiveContainer>
                    </div>
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader>
                    <CardTitle className="text-base">Performa Unit Kerja (Kehadiran %)</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="h-[300px] w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={performaUnitData} layout="vertical" margin={{ top: 5, right: 30, left: 20, bottom: 5 }}>
                          <defs>
                            <linearGradient id="colorRate" x1="0" y1="0" x2="1" y2="0">
                              <stop offset="0%" stopColor="#3b82f6" stopOpacity={0.8}/>
                              <stop offset="100%" stopColor="#8b5cf6" stopOpacity={0.8}/>
                            </linearGradient>
                          </defs>
                          <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="#e2e8f0" />
                          <XAxis type="number" domain={[0, 100]} stroke="#64748b" fontSize={12} tickLine={false} axisLine={false} />
                          <YAxis dataKey="name" type="category" stroke="#64748b" fontSize={11} tickLine={false} axisLine={false} width={90} />
                          <Tooltip cursor={{fill: '#f8fafc'}} contentStyle={{ borderRadius: '8px', border: '1px solid #e2e8f0', boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)' }} />
                          <Bar dataKey="rate" name="Tingkat Kehadiran (%)" fill="url(#colorRate)" radius={[0, 4, 4, 0]} barSize={24}>
                            <LabelList dataKey="rate" position="right" fontSize={11} fill="#64748b" formatter={(value: number) => `${value}%`} />
                          </Bar>
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  </CardContent>
                </Card>
              </div>

              {/* Middle Row 2: Charts */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <Card>
                  <CardHeader>
                    <CardTitle className="text-base">Distribusi Status Kehadiran</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="h-[300px] w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <LineChart data={distribusiStatusData}>
                          <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                          <XAxis dataKey="week" stroke="#64748b" fontSize={12} tickLine={false} axisLine={false} />
                          <YAxis stroke="#64748b" fontSize={12} tickLine={false} axisLine={false} />
                          <Tooltip contentStyle={{ borderRadius: '8px', border: 'none', boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)' }} />
                          <Legend iconType="circle" wrapperStyle={{ fontSize: '12px' }} />
                          <Line type="monotone" dataKey="hadir" name="Hadir (%)" stroke="#10b981" strokeWidth={3} dot={{r: 4}} activeDot={{r: 6}} />
                          <Line type="monotone" dataKey="cuti" name="Cuti (%)" stroke="#f59e0b" strokeWidth={3} dot={{r: 4}} />
                          <Line type="monotone" dataKey="sakit" name="Sakit (%)" stroke="#3b82f6" strokeWidth={3} dot={{r: 4}} />
                          <Line type="monotone" dataKey="dinas" name="Dinas Luar (%)" stroke="#8b5cf6" strokeWidth={3} dot={{r: 4}} />
                        </LineChart>
                      </ResponsiveContainer>
                    </div>
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader>
                    <CardTitle className="text-base">Analisa Keterlambatan (Durasi)</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="h-[300px] w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={analisaKeterlambatanData}>
                          <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                          <XAxis dataKey="week" stroke="#64748b" fontSize={12} tickLine={false} axisLine={false} />
                          <YAxis stroke="#64748b" fontSize={12} tickLine={false} axisLine={false} />
                          <Tooltip cursor={{fill: '#f1f5f9'}} contentStyle={{ borderRadius: '8px', border: 'none', boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)' }} />
                          <Legend iconType="circle" wrapperStyle={{ fontSize: '12px' }} />
                          <Bar dataKey="0-15m" stackId="a" fill="#fbbf24" radius={[0, 0, 4, 4]} />
                          <Bar dataKey="16-30m" stackId="a" fill="#f59e0b" />
                          <Bar dataKey="30-60m" stackId="a" fill="#ea580c" />
                          <Bar dataKey=">60m" stackId="a" fill="#b91c1c" radius={[4, 4, 0, 0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  </CardContent>
                </Card>
              </div>

              {/* Bottom Row: Wall of Fame */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                <Card className="border-emerald-200 shadow-sm">
                  <CardHeader className="bg-emerald-50 border-b border-emerald-100 pb-4">
                    <CardTitle className="text-base flex items-center text-emerald-800">
                      <Award className="h-5 w-5 mr-2 text-emerald-600" />
                      Early Birds (Top 5)
                    </CardTitle>
                    <p className="text-xs text-emerald-600/80">Kedatangan paling konsisten awal</p>
                  </CardHeader>
                  <CardContent className="p-0">
                    <div className="divide-y divide-emerald-100">
                      {earlyBirds.map((person, idx) => (
                        <div key={idx} className="flex items-center justify-between p-3 hover:bg-emerald-50/50 transition-colors">
                          <div className="flex items-center gap-3">
                            <div className="h-6 w-6 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center text-xs font-bold">
                              {idx + 1}
                            </div>
                            <div>
                              <p className="text-sm font-medium text-slate-900">{person.name}</p>
                              <p className="text-xs text-slate-500">{person.dept}</p>
                            </div>
                          </div>
                          <span className="text-sm font-semibold text-emerald-600">{person.time}</span>
                        </div>
                      ))}
                    </div>
                  </CardContent>
                </Card>

                <Card className="border-rose-200 shadow-sm">
                  <CardHeader className="bg-rose-50 border-b border-rose-100 pb-4">
                    <CardTitle className="text-base flex items-center text-rose-800">
                      <AlertTriangle className="h-5 w-5 mr-2 text-rose-600" />
                      Frequent Late
                    </CardTitle>
                    <p className="text-xs text-rose-600/80">Perlu peningkatan kedisiplinan</p>
                  </CardHeader>
                  <CardContent className="p-0">
                    <div className="divide-y divide-rose-100">
                      {frequentLate.map((person, idx) => (
                        <div key={idx} className="flex items-center justify-between p-3 hover:bg-rose-50/50 transition-colors">
                          <div className="flex items-center gap-3">
                            <div className="h-6 w-6 rounded-full bg-rose-100 text-rose-700 flex items-center justify-center text-xs font-bold">
                              {idx + 1}
                            </div>
                            <div>
                              <p className="text-sm font-medium text-slate-900">{person.name}</p>
                              <p className="text-xs text-slate-500">{person.dept}</p>
                            </div>
                          </div>
                          <span className="text-sm font-semibold text-rose-600">{person.count}</span>
                        </div>
                      ))}
                    </div>
                  </CardContent>
                </Card>

                <Card className="border-amber-200 shadow-sm">
                  <CardHeader className="bg-amber-50 border-b border-amber-100 pb-4">
                    <CardTitle className="text-base flex items-center text-amber-800">
                      <Timer className="h-5 w-5 mr-2 text-amber-600" />
                      Early Runners
                    </CardTitle>
                    <p className="text-xs text-amber-600/80">Pulang lebih awal dari jadwal</p>
                  </CardHeader>
                  <CardContent className="p-0">
                    <div className="divide-y divide-amber-100">
                      {earlyRunners.map((person, idx) => (
                        <div key={idx} className="flex items-center justify-between p-3 hover:bg-amber-50/50 transition-colors">
                          <div className="flex items-center gap-3">
                            <div className="h-6 w-6 rounded-full bg-amber-100 text-amber-700 flex items-center justify-center text-xs font-bold">
                              {idx + 1}
                            </div>
                            <div>
                              <p className="text-sm font-medium text-slate-900">{person.name}</p>
                              <p className="text-xs text-slate-500">{person.dept}</p>
                            </div>
                          </div>
                          <span className="text-sm font-semibold text-amber-600">{person.count}</span>
                        </div>
                      ))}
                    </div>
                  </CardContent>
                </Card>
              </div>
            </div>
          </div>
        </TabsContent>

        <TabsContent value="persetujuan">
          <Card>
            <CardHeader>
              <CardTitle>Daftar Permintaan Persetujuan (Izin &amp; Absen Telat)</CardTitle>
            </CardHeader>
            <CardContent>
              {pendingRequests.length === 0 ? (
                <div className="text-center py-10 text-slate-500">Belum ada permintaan izin atau absen telat yang perlu disetujui.</div>
              ) : (
                <div className="rounded-md border">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Nama Karyawan</TableHead>
                        <TableHead>NIP</TableHead>
                        <TableHead>Jenis</TableHead>
                        <TableHead>Tanggal / Jam</TableHead>
                        <TableHead>Keterangan / Lokasi</TableHead>
                        <TableHead className="text-right">Aksi</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {pendingRequests.map((req) => {
                        const isLateReq = req.status === 'pending_telat';
                        const locObj = typeof req.location === 'object' && req.location !== null ? req.location as { reason?: string; address?: string; endDate?: string } : null;
                        const detailText = locObj ? (locObj.reason || locObj.address || JSON.stringify(req.location)) : (req.location as string || '-');
                        const typeLabel =
                          req.type === 'dinas_luar'
                            ? 'Dinas Luar'
                            : req.type === 'sakit'
                              ? 'Sakit'
                              : req.type === 'Cuti' || req.type === 'cuti'
                                ? 'Cuti Tahunan'
                                : req.type === 'izin'
                                  ? 'Izin'
                                  : req.type.replace('_', ' ');
                        return (
                          <TableRow key={req.id}>
                            <TableCell className="font-medium">{req.name}</TableCell>
                            <TableCell>{req.nip}</TableCell>
                            <TableCell>
                              {isLateReq ? (
                                <div className="flex flex-col gap-1">
                                  <span className="inline-flex w-fit items-center rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-medium text-amber-800">
                                    Absen Telat
                                  </span>
                                  {req.shift && <span className="text-[11px] text-slate-500">Shift: {req.shift}</span>}
                                </div>
                              ) : (
                                <span className={`inline-flex w-fit items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${
                                  req.type === 'dinas_luar'
                                    ? 'bg-purple-100 text-purple-800'
                                    : req.type === 'sakit'
                                      ? 'bg-blue-100 text-blue-800'
                                      : 'bg-slate-100 text-slate-800'
                                }`}>
                                  {typeLabel}
                                </span>
                              )}
                            </TableCell>
                            <TableCell>
                              {isLateReq ? (
                                <span>{req.date} ({req.time || '-'})</span>
                              ) : (
                                <span>{req.date} {(locObj?.endDate && locObj.endDate !== req.date) ? `s/d ${locObj.endDate}` : ""}</span>
                              )}
                            </TableCell>
                            <TableCell className="max-w-xs">
                              <div className="truncate" title={detailText}>
                                {detailText}
                              </div>
                              {req.photoUrl && req.photoUrl !== 'Image too large to save in spreadsheet' && (
                                <div className="mt-1">
                                  <button
                                    type="button"
                                    onClick={() => setPreviewAttachment({
                                      url: req.photoUrl!,
                                      title: `${isLateReq ? 'Foto Absen Telat' : `Bukti ${typeLabel}`} - ${req.name} (${req.date})`
                                    })}
                                    className="text-xs text-blue-600 hover:underline inline-flex items-center gap-1"
                                  >
                                    <FileText className="h-3.5 w-3.5" />
                                    {isLateReq ? 'Lihat Foto Absen' : 'Lihat Bukti Lampiran'}
                                  </button>
                                </div>
                              )}
                            </TableCell>
                            <TableCell className="text-right">
                              <div className="flex justify-end gap-2">
                                <Button 
                                  size="sm" 
                                  className="bg-emerald-600 hover:bg-emerald-700 text-white flex items-center gap-1"
                                  onClick={() => handleApproveLeave(req.id, req.type, req.status)}
                                >
                                  <Check className="h-4 w-4" />
                                  Setujui
                                </Button>
                                <Button 
                                  size="sm" 
                                  variant="outline" 
                                  className="border-rose-200 text-rose-600 hover:bg-rose-50 flex items-center gap-1"
                                  onClick={() => handleRejectLeave(req.id)}
                                >
                                  <X className="h-4 w-4" />
                                  Tolak
                                </Button>
                              </div>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              )}
            </CardContent>
          </Card>

          <Dialog open={!!previewAttachment} onOpenChange={(open) => { if (!open) setPreviewAttachment(null); }}>
            <DialogContent className="sm:max-w-lg">
              <DialogHeader>
                <DialogTitle>{previewAttachment?.title}</DialogTitle>
              </DialogHeader>
              {previewAttachment && (
                <div className="space-y-3">
                  <div className="flex flex-col items-center justify-center rounded-md border bg-slate-50 p-2 min-h-[200px]">
                    <img
                      src={previewAttachment.url}
                      alt={previewAttachment.title}
                      className="max-h-96 w-auto rounded object-contain"
                      onError={(e) => {
                        const img = e.currentTarget;
                        img.style.display = 'none';
                        const iframe = img.nextElementSibling as HTMLIFrameElement | null;
                        if (iframe) iframe.style.display = 'block';
                      }}
                    />
                    <iframe
                      src={previewAttachment.url}
                      title={previewAttachment.title}
                      className="hidden w-full h-96 rounded border bg-white"
                    />
                  </div>
                  <div className="flex justify-end">
                    <a
                      href={previewAttachment.url}
                      target="_blank"
                      rel="noreferrer"
                      className="text-xs text-blue-600 hover:underline"
                    >
                      Buka di Tab Baru / Unduh
                    </a>
                  </div>
                </div>
              )}
            </DialogContent>
          </Dialog>
        </TabsContent>

        <TabsContent value="holidays">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle>Daftar Hari Libur Nasional</CardTitle>
              <div className="flex gap-2">
                <Dialog open={isImportOpen} onOpenChange={setIsImportOpen}>
                  <DialogTrigger render={
                    <Button variant="outline" className="flex items-center gap-2">
                      <Upload className="h-4 w-4" />
                      Import Excel
                    </Button>
                  } />
                  <DialogContent>
                    <DialogHeader>
                      <DialogTitle>Import Data Hari Libur</DialogTitle>
                    </DialogHeader>
                    <div className="space-y-4 py-4">
                      <div className="space-y-2">
                        <Label>Format File</Label>
                        <p className="text-sm text-slate-500">
                          Pastikan file Excel/CSV Anda sesuai dengan format yang ditentukan. Anda dapat mengunduh contoh format di bawah ini.
                        </p>
                        <Button variant="secondary" onClick={handleDownloadTemplate} className="w-full flex items-center justify-center gap-2">
                          <Download className="h-4 w-4" />
                          Unduh Contoh Format
                        </Button>
                      </div>
                      <div className="space-y-2">
                        <Label htmlFor="file-upload">Upload File</Label>
                        <Input id="file-upload" type="file" accept=".csv, application/vnd.openxmlformats-officedocument.spreadsheetml.sheet, application/vnd.ms-excel" />
                      </div>
                    </div>
                    <DialogFooter>
                      <Button variant="outline" onClick={() => setIsImportOpen(false)}>Batal</Button>
                      <Button onClick={() => setIsImportOpen(false)}>Import Data</Button>
                    </DialogFooter>
                  </DialogContent>
                </Dialog>

                <Dialog open={isAddHolidayOpen} onOpenChange={setIsAddHolidayOpen}>
                  <DialogTrigger render={
                    <Button className="flex items-center gap-2">
                      <Plus className="h-4 w-4" />
                      Tambah Hari Libur
                    </Button>
                  } />
                  <DialogContent>
                    <DialogHeader>
                      <DialogTitle>Tambah Hari Libur Nasional</DialogTitle>
                    </DialogHeader>
                    <div className="space-y-4 py-4">
                      <div className="space-y-2">
                        <Label htmlFor="holiday-date">Tanggal</Label>
                        <Input 
                          id="holiday-date" 
                          type="date" 
                          value={newHolidayDate}
                          onChange={(e) => setNewHolidayDate(e.target.value)}
                        />
                      </div>
                      <div className="space-y-2">
                        <Label htmlFor="holiday-name">Keterangan</Label>
                        <Input 
                          id="holiday-name" 
                          placeholder="Contoh: Idul Fitri" 
                          value={newHolidayName}
                          onChange={(e) => setNewHolidayName(e.target.value)}
                        />
                      </div>
                    </div>
                    <DialogFooter>
                      <Button variant="outline" onClick={() => setIsAddHolidayOpen(false)}>Batal</Button>
                      <Button onClick={handleAddHoliday} disabled={!newHolidayDate || !newHolidayName}>Simpan</Button>
                    </DialogFooter>
                  </DialogContent>
                </Dialog>
              </div>
            </CardHeader>
            <CardContent>
              {holidays.length === 0 ? (
                <div className="text-center py-10 text-slate-500">Belum ada data hari libur.</div>
              ) : (
                <div className="rounded-md border">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="w-[150px]">Tanggal</TableHead>
                        <TableHead>Keterangan</TableHead>
                        <TableHead className="text-right w-[100px]">Aksi</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {holidays.map((holiday) => (
                        <TableRow key={holiday.id}>
                          <TableCell className="font-medium">
                            {new Date(holiday.date).toLocaleDateString('id-ID', {
                              weekday: 'long',
                              year: 'numeric',
                              month: 'long',
                              day: 'numeric'
                            })}
                          </TableCell>
                          <TableCell>{holiday.name}</TableCell>
                          <TableCell className="text-right">
                            <Button 
                              variant="ghost" 
                              size="icon" 
                              className="text-red-500 hover:text-red-700 hover:bg-red-50"
                              onClick={() => handleDeleteHoliday(holiday.id)}
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="pengumuman">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle>Pengumuman</CardTitle>
              <Dialog open={isAddAnnouncementOpen} onOpenChange={setIsAddAnnouncementOpen}>
                <DialogTrigger render={
                  <Button className="flex items-center gap-2">
                    <Plus className="h-4 w-4" />
                    Buat Pengumuman
                  </Button>
                } />
                <DialogContent>
                  <DialogHeader>
                    <DialogTitle>Buat Pengumuman Baru</DialogTitle>
                  </DialogHeader>
                  <div className="space-y-4 py-4">
                    <div className="space-y-2">
                      <Label htmlFor="announcement-title">Judul Pengumuman</Label>
                      <Input 
                        id="announcement-title" 
                        placeholder="Contoh: Rapat Evaluasi Bulanan" 
                        value={newAnnouncementTitle}
                        onChange={(e) => setNewAnnouncementTitle(e.target.value)}
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="announcement-content">Isi Pengumuman</Label>
                      <Input 
                        id="announcement-content" 
                        placeholder="Detail pengumuman..." 
                        value={newAnnouncementContent}
                        onChange={(e) => setNewAnnouncementContent(e.target.value)}
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="announcement-expiry">Tanggal Kadaluarsa</Label>
                      <Input 
                        id="announcement-expiry" 
                        type="date" 
                        value={newAnnouncementExpiry}
                        onChange={(e) => setNewAnnouncementExpiry(e.target.value)}
                      />
                    </div>
                  </div>
                  <DialogFooter>
                    <Button variant="outline" onClick={() => setIsAddAnnouncementOpen(false)}>Batal</Button>
                    <Button onClick={handleAddAnnouncement} disabled={!newAnnouncementTitle || !newAnnouncementContent || !newAnnouncementExpiry}>Simpan</Button>
                  </DialogFooter>
                </DialogContent>
              </Dialog>
            </CardHeader>
            <CardContent>
              {announcements.length === 0 ? (
                <div className="text-center py-10 text-slate-500">Belum ada pengumuman.</div>
              ) : (
                <div className="rounded-md border">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Tanggal Dibuat</TableHead>
                        <TableHead>Judul</TableHead>
                        <TableHead>Isi</TableHead>
                        <TableHead>Kadaluarsa</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead className="text-right">Aksi</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {announcements.map((announcement) => (
                        <TableRow key={announcement.id}>
                          <TableCell className="whitespace-nowrap">
                            {new Date(announcement.date).toLocaleDateString('id-ID')}
                          </TableCell>
                          <TableCell className="font-medium">{announcement.title}</TableCell>
                          <TableCell className="max-w-[200px] truncate">{announcement.content}</TableCell>
                          <TableCell className="whitespace-nowrap">
                            {new Date(announcement.expiryDate).toLocaleDateString('id-ID')}
                          </TableCell>
                          <TableCell>
                            <span className={`px-2 py-1 rounded-full text-xs font-medium ${announcement.isActive ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-700'}`}>
                              {announcement.isActive ? 'Aktif' : 'Nonaktif'}
                            </span>
                          </TableCell>
                          <TableCell className="text-right">
                            <div className="flex justify-end gap-2">
                              <Button 
                                variant="outline" 
                                size="sm"
                                onClick={() => handleToggleAnnouncementStatus(announcement.id)}
                              >
                                {announcement.isActive ? 'Nonaktifkan' : 'Aktifkan'}
                              </Button>
                              <Button 
                                variant="ghost" 
                                size="icon" 
                                className="text-red-500 hover:text-red-700 hover:bg-red-50"
                                onClick={() => handleDeleteAnnouncement(announcement.id)}
                              >
                                <Trash2 className="h-4 w-4" />
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="kegiatan" className="space-y-6">
          <ActivityScheduleManager />

          <Card>
            <CardHeader className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div>
                <CardTitle>Rekap Absensi Senam Pagi &amp; Upacara Apel</CardTitle>
                <p className="text-xs text-slate-500 mt-1">
                  Data tersimpan pada sheet terpisah (<strong>AbsensiSenam</strong> &amp; <strong>AbsensiApel</strong>) agar tidak berbenturan dengan absensi harian.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="outline" size="sm" onClick={fetchActivityAttendance}>
                  <RefreshCw className="h-4 w-4 mr-1.5" />
                  Refresh
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={async () => {
                    const filtered = activityAttendance.filter((r) => {
                      const matchType = activityFilterType === "all" || r.activityType === activityFilterType;
                      const q = activitySearch.toLowerCase();
                      const matchSearch =
                        !q ||
                        (r.name || "").toLowerCase().includes(q) ||
                        (r.nip || "").toLowerCase().includes(q) ||
                        (r.activityName || "").toLowerCase().includes(q);
                      return matchType && matchSearch;
                    });
                    const workbook = new ExcelJS.Workbook();
                    const ws = workbook.addWorksheet("Absensi Senam & Apel");
                    ws.mergeCells("A1:H1");
                    ws.getCell("A1").value = `Rekap Absensi Kegiatan (Senam & Apel) - ${puskesmasName}`;
                    ws.getCell("A1").font = { size: 14, bold: true };
                    ws.getCell("A1").alignment = { horizontal: "center" };
                    ws.getRow(3).values = ["Tanggal", "Jam", "Nama Karyawan", "NIP", "Jenis", "Nama Kegiatan", "Lokasi", "Status"];
                    ws.getRow(3).font = { bold: true };
                    filtered.forEach((r) => {
                      ws.addRow([
                        r.date,
                        r.time,
                        r.name,
                        r.nip,
                        r.activityType === "apel" ? "Upacara Apel" : "Senam Pagi",
                        r.activityName,
                        `${r.location || "-"} (${r.distance || 0} m)`,
                        r.status || "Hadir",
                      ]);
                    });
                    ws.columns.forEach((c) => { c.width = 18; });
                    ws.getColumn(3).width = 25;
                    const buffer = await workbook.xlsx.writeBuffer();
                    const blob = new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
                    const url = window.URL.createObjectURL(blob);
                    const a = document.createElement("a");
                    a.href = url;
                    a.download = `Absensi_Senam_Apel_${format(getServerTime(), "yyyy-MM-dd")}.xlsx`;
                    a.click();
                    window.URL.revokeObjectURL(url);
                  }}
                >
                  <Download className="h-4 w-4 mr-1.5" />
                  Ekspor Excel
                </Button>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex flex-col sm:flex-row gap-3">
                <Select value={activityFilterType} onValueChange={setActivityFilterType}>
                  <SelectTrigger className="w-full sm:w-52">
                    <SelectValue placeholder="Filter Kegiatan" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Semua Kegiatan</SelectItem>
                    <SelectItem value="senam">Senam Pagi (AbsensiSenam)</SelectItem>
                    <SelectItem value="apel">Upacara Apel (AbsensiApel)</SelectItem>
                  </SelectContent>
                </Select>
                <Input
                  placeholder="Cari nama, NIP, atau kegiatan..."
                  value={activitySearch}
                  onChange={(e) => setActivitySearch(e.target.value)}
                  className="max-w-sm"
                />
              </div>

              {(() => {
                const filteredActivities = activityAttendance.filter((r) => {
                  const matchType = activityFilterType === "all" || r.activityType === activityFilterType;
                  const q = activitySearch.toLowerCase();
                  const matchSearch =
                    !q ||
                    (r.name || "").toLowerCase().includes(q) ||
                    (r.nip || "").toLowerCase().includes(q) ||
                    (r.activityName || "").toLowerCase().includes(q);
                  return matchType && matchSearch;
                });

                if (filteredActivities.length === 0) {
                  return (
                    <div className="text-center py-10 text-slate-500 text-sm">
                      Belum ada data absensi Senam Pagi atau Upacara Apel.
                    </div>
                  );
                }

                return (
                  <div className="rounded-md border overflow-x-auto">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Tanggal &amp; Jam</TableHead>
                          <TableHead>Nama Karyawan</TableHead>
                          <TableHead>Kegiatan</TableHead>
                          <TableHead>Lokasi &amp; Jarak</TableHead>
                          <TableHead>Status</TableHead>
                          <TableHead>Foto</TableHead>
                          <TableHead className="text-right">Aksi</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {filteredActivities.map((rec) => (
                          <TableRow key={`${rec.activityType}-${rec.id}`}>
                            <TableCell className="whitespace-nowrap">
                              <div className="font-medium">{rec.date}</div>
                              <div className="text-xs text-slate-500">{rec.time} WIB</div>
                            </TableCell>
                            <TableCell>
                              <div className="font-medium">{rec.name}</div>
                              <div className="text-xs text-slate-500">{rec.nip}</div>
                            </TableCell>
                            <TableCell>
                              <div className="font-medium">{rec.activityName}</div>
                              <span
                                className={`inline-block mt-0.5 text-[10px] font-semibold px-2 py-0.5 rounded-full ${
                                  rec.activityType === "apel"
                                    ? "bg-indigo-100 text-indigo-700"
                                    : "bg-teal-100 text-teal-700"
                                }`}
                              >
                                {rec.activityType === "apel" ? "Apel" : "Senam"}
                              </span>
                            </TableCell>
                            <TableCell>
                              <div className="text-sm">{rec.location || "-"}</div>
                              <div className="text-xs text-slate-500">Jarak: {rec.distance || 0} m</div>
                            </TableCell>
                            <TableCell>
                              <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-emerald-100 text-emerald-700">
                                {rec.status || "Hadir"}
                              </span>
                            </TableCell>
                            <TableCell>
                              {rec.photoUrl && rec.photoUrl !== "Image too large to save in spreadsheet" ? (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setPreviewAttachment({
                                      url: rec.photoUrl,
                                      title: `Foto ${rec.activityName} - ${rec.name} (${rec.date})`,
                                    })
                                  }
                                  className="text-xs text-blue-600 hover:underline inline-flex items-center gap-1"
                                >
                                  <FileText className="h-3.5 w-3.5" />
                                  Lihat Foto
                                </button>
                              ) : (
                                <span className="text-xs text-slate-400">-</span>
                              )}
                            </TableCell>
                            <TableCell className="text-right">
                              <Button
                                variant="ghost"
                                size="icon"
                                className="text-red-500 hover:text-red-700 hover:bg-red-50"
                                onClick={async () => {
                                  const res = await fetch(`/api/activity-attendance/${rec.activityType}/${rec.id}`, {
                                    method: "DELETE",
                                  });
                                  if (res.ok) {
                                    toast.success("Data absensi kegiatan dihapus");
                                    fetchActivityAttendance();
                                  } else {
                                    toast.error("Gagal menghapus data");
                                  }
                                }}
                              >
                                <Trash2 className="h-4 w-4" />
                              </Button>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                );
              })()}
            </CardContent>
          </Card>

          <Dialog open={!!previewAttachment} onOpenChange={(open) => { if (!open) setPreviewAttachment(null); }}>
            <DialogContent className="sm:max-w-lg">
              <DialogHeader>
                <DialogTitle>{previewAttachment?.title}</DialogTitle>
              </DialogHeader>
              {previewAttachment && (
                <div className="flex flex-col items-center justify-center rounded-md border bg-slate-50 p-2 min-h-[200px]">
                  <img
                    src={previewAttachment.url}
                    alt={previewAttachment.title}
                    className="max-h-96 w-auto rounded object-contain"
                  />
                </div>
              )}
            </DialogContent>
          </Dialog>
        </TabsContent>
      </Tabs>
    </div>
  );
}
