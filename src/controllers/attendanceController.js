const { StoreAttendance } = require('../models/AttendanceSchedule');
const { StoreEmployee } = require('../models/Employee');
const { StoreAuditLog, StoreSetting } = require('../models/Others');
const { 
  validateDateParams, 
  isDateInRange, 
  extractLocalDateStr, 
  calculateWorkingHoursSummary, 
  calculateEmployeeWiseSummary 
} = require('../utils/dateUtils');

exports.getAttendance = async (req, res) => {
  try {
    await StoreAttendance.syncWithMongo();
    await StoreEmployee.syncWithMongo();
    const { date, employeeId, department, fromDate, toDate, dateFrom, dateTo } = req.query;
    let list = StoreAttendance.find();

    const dateValidation = validateDateParams(fromDate || dateFrom, toDate || dateTo);
    if (!dateValidation.valid) {
      return res.status(400).json({ success: false, message: dateValidation.error });
    }
    const { from, to } = dateValidation;

    if (date) {
      list = list.filter(a => {
        const d = a.date || extractLocalDateStr(a.checkIn);
        return d === date;
      });
    }

    if (from || to) {
      list = list.filter(a => {
        const d = a.date || a.checkIn || a.createdAt;
        return isDateInRange(d, from, to);
      });
    }

    // Role-based security: Employee only accesses personal records, ignore query spoofing
    if (req.user.role === 'Employee') {
      list = list.filter(a => a.employee === req.user.employeeId);
    } else if (employeeId) {
      list = list.filter(a => a.employee === employeeId);
    }

    if (department) {
      list = list.filter(a => a.department === department);
    }

    // Standard daily working hours rule: fixed 6 hours per completed working day (configurable in settings)
    const setting = StoreSetting.findOne();
    const dailyHours = setting && Number(setting.workHoursPerDay) > 0 ? Number(setting.workHoursPerDay) : 6;

    const workingHoursSummary = calculateWorkingHoursSummary(list, dailyHours);

    // For Admin: Calculate independent employee-wise working hours summary
    let employeeSummaries;
    if (req.user.role === 'Admin') {
      const allEmployees = StoreEmployee.find();
      const targetEmployees = employeeId 
        ? allEmployees.filter(e => e._id === employeeId) 
        : allEmployees;
      employeeSummaries = calculateEmployeeWiseSummary(list, targetEmployees, dailyHours);
    }

    res.json({ 
      success: true, 
      count: list.length, 
      data: list, 
      workingHoursSummary, 
      employeeSummaries 
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

exports.checkIn = async (req, res) => {
  try {
    const employeeId = req.user.employeeId;
    if (!employeeId) {
      return res.status(400).json({ success: false, message: 'User does not have an associated employee profile' });
    }

    const todayStr = new Date().toISOString().split('T')[0];

    // Check if employee already has an ACTIVE attendance session (checkIn exists, checkOut is null)
    const allSessions = StoreAttendance.find({ employee: employeeId });
    const activeSession = allSessions.find(a => a.checkIn && !a.checkOut);

    if (activeSession) {
      return res.status(400).json({
        success: false,
        message: 'You are already checked in.'
      });
    }

    const now = new Date();
    const hours = now.getHours();
    const minutes = now.getMinutes();
    const isLate = hours > 9 || (hours === 9 && minutes > 15);

    const employee = StoreEmployee.findById(employeeId);
    const { location } = req.body;

    const record = StoreAttendance.create({
      employee: employeeId,
      employeeCode: employee ? employee.employeeCode : 'N/A',
      employeeName: employee ? `${employee.firstName} ${employee.lastName}` : 'N/A',
      date: todayStr,
      checkIn: now.toISOString(),
      checkOut: null,
      status: isLate ? 'Late Arrival' : 'Present',
      workingHours: 0,
      isLate,
      checkInLocation: location || null
    });

    StoreAuditLog.create({
      action: 'CLOCK_IN',
      performedBy: req.user.username || req.user.email,
      role: req.user.role,
      module: 'Attendance',
      details: `Employee ${record.employeeName || req.user.username} clocked in at ${now.toLocaleTimeString()}`,
      ipAddress: req.ip || '127.0.0.1'
    });

    res.status(201).json({ success: true, message: 'Clocked in successfully', data: record });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

exports.checkOut = async (req, res) => {
  try {
    const employeeId = req.user.employeeId;
    if (!employeeId) {
      return res.status(400).json({ success: false, message: 'User does not have an associated employee profile' });
    }

    // Locate the active session (checkIn exists, checkOut is null)
    const allSessions = StoreAttendance.find({ employee: employeeId });
    const activeSession = allSessions.slice().reverse().find(a => a.checkIn && !a.checkOut);

    if (!activeSession) {
      return res.status(400).json({
        success: false,
        message: 'Please clock in first.'
      });
    }

    const now = new Date();
    const checkInTime = new Date(activeSession.checkIn);
    const diffMs = now - checkInTime;
    const workingHours = parseFloat((diffMs / (1000 * 60 * 60)).toFixed(2));

    const isEarlyDeparture = workingHours < 8.0;
    const { location } = req.body;

    const record = StoreAttendance.findByIdAndUpdate(activeSession._id, {
      checkOut: now.toISOString(),
      workingHours,
      isEarlyDeparture,
      status: workingHours < 4.5 ? 'Half Day' : (activeSession.isLate ? 'Late Arrival' : 'Present'),
      checkOutLocation: location || null
    });

    StoreAuditLog.create({
      action: 'CLOCK_OUT',
      performedBy: req.user.username || req.user.email,
      role: req.user.role,
      module: 'Attendance',
      details: `Employee ${record.employeeName || req.user.username} clocked out. Working hours: ${workingHours}`,
      ipAddress: req.ip || '127.0.0.1'
    });

    res.json({ success: true, message: 'Clocked out successfully', data: record });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

exports.correctAttendance = async (req, res) => {
  try {
    const { attendanceId, checkIn, checkOut, status, reason } = req.body;
    if (!reason) {
      return res.status(400).json({ success: false, message: 'Reason is required for manual attendance correction' });
    }

    const record = StoreAttendance.findByIdAndUpdate(attendanceId, {
      checkIn,
      checkOut,
      status,
      isManualCorrection: true,
      correctionReason: reason,
      correctedBy: req.user.email
    });

    StoreAuditLog.create({
      action: 'ATTENDANCE_CORRECTION',
      performedBy: req.user.email,
      role: req.user.role,
      module: 'Attendance',
      details: `Corrected attendance for ${record.employeeName} on ${record.date}. Reason: ${reason}`
    });

    res.json({ success: true, message: 'Attendance corrected successfully', data: record });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

exports.updateAttendance = async (req, res) => {
  try {
    await StoreAttendance.syncWithMongo();
    const { id } = req.params;
    const record = StoreAttendance.findById(id);
    if (!record) {
      return res.status(404).json({ success: false, message: 'Attendance record not found' });
    }

    const { date, checkIn, checkOut, status, workingHours, reason } = req.body;
    let computedHours = record.workingHours;
    if (checkIn && checkOut) {
      const diffMs = new Date(checkOut) - new Date(checkIn);
      if (!isNaN(diffMs) && diffMs > 0) {
        computedHours = parseFloat((diffMs / (1000 * 60 * 60)).toFixed(2));
      }
    } else if (workingHours !== undefined) {
      computedHours = Number(workingHours) || 0;
    }

    const updated = StoreAttendance.findByIdAndUpdate(id, {
      date: date || record.date,
      checkIn: checkIn !== undefined ? checkIn : record.checkIn,
      checkOut: checkOut !== undefined ? checkOut : record.checkOut,
      status: status || record.status,
      workingHours: computedHours,
      isManualCorrection: true,
      correctionReason: reason || 'Admin updated session details',
      correctedBy: req.user.username || req.user.email
    });

    StoreAuditLog.create({
      action: 'ATTENDANCE_EDITED',
      performedBy: req.user.username || req.user.email,
      role: req.user.role,
      module: 'Attendance',
      details: `Admin edited attendance session for ${record.employeeName || 'Employee'} (ID: ${id}) on ${date || record.date}`,
      ipAddress: req.ip || '127.0.0.1'
    });

    res.json({ success: true, message: 'Attendance session updated successfully', data: updated });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

exports.deleteAttendance = async (req, res) => {
  try {
    await StoreAttendance.syncWithMongo();
    const { id } = req.params;
    const record = StoreAttendance.findById(id);
    if (!record) {
      return res.status(404).json({ success: false, message: 'Attendance record not found' });
    }

    StoreAttendance.findByIdAndDelete(id);

    StoreAuditLog.create({
      action: 'ATTENDANCE_DELETED',
      performedBy: req.user.username || req.user.email,
      role: req.user.role,
      module: 'Attendance',
      details: `Admin deleted attendance session for ${record.employeeName || 'Employee'} (ID: ${id}) on ${record.date}`,
      ipAddress: req.ip || '127.0.0.1'
    });

    res.json({ success: true, message: 'Attendance session deleted successfully' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};
