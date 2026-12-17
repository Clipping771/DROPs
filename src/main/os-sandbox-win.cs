// DROPs Windows command sandbox launcher.
// Runs one command line inside an AppContainer: no capabilities (so no network unless asked) and
// write access only to the folders it is given. Every process it starts lives in a job object that
// is killed when this launcher exits.
//
// Usage: launcher.exe <containerName> <net 0|1> <cwd> <grant1|grant2|...> <base64 utf-8 command line>
//        launcher.exe --delete <containerName>
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;

public static class DropsOsSandbox {
  [StructLayout(LayoutKind.Sequential)] struct SID_AND_ATTRIBUTES { public IntPtr Sid; public uint Attributes; }
  [StructLayout(LayoutKind.Sequential)] struct SECURITY_CAPABILITIES { public IntPtr AppContainerSid; public IntPtr Capabilities; public uint CapabilityCount; public uint Reserved; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct STARTUPINFO {
    public int cb; public string lpReserved; public string lpDesktop; public string lpTitle;
    public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
    public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
  }
  [StructLayout(LayoutKind.Sequential)] struct STARTUPINFOEX { public STARTUPINFO StartupInfo; public IntPtr lpAttributeList; }
  [StructLayout(LayoutKind.Sequential)] struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }
  [StructLayout(LayoutKind.Sequential)]
  struct JOBOBJECT_BASIC_LIMIT_INFORMATION {
    public long PerProcessUserTimeLimit, PerJobUserTimeLimit; public uint LimitFlags; public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize;
    public uint ActiveProcessLimit; public UIntPtr Affinity; public uint PriorityClass, SchedulingClass;
  }
  [StructLayout(LayoutKind.Sequential)] struct IO_COUNTERS { public ulong a, b, c, d, e, f; }
  [StructLayout(LayoutKind.Sequential)]
  struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
    public JOBOBJECT_BASIC_LIMIT_INFORMATION Basic; public IO_COUNTERS Io;
    public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
  }

  [DllImport("userenv.dll", CharSet = CharSet.Unicode)] static extern int CreateAppContainerProfile(string name, string display, string desc, IntPtr caps, uint count, out IntPtr sid);
  [DllImport("userenv.dll", CharSet = CharSet.Unicode)] static extern int DeleteAppContainerProfile(string name);
  [DllImport("userenv.dll", CharSet = CharSet.Unicode)] static extern int DeriveAppContainerSidFromAppContainerName(string name, out IntPtr sid);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool ConvertStringSidToSid(string s, out IntPtr sid);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr size);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attr, IntPtr value, IntPtr size, IntPtr prev, IntPtr retSize);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CreateProcess(string app, StringBuilder cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string cwd, ref STARTUPINFOEX si, out PROCESS_INFORMATION pi);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr GetStdHandle(int n);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetHandleInformation(IntPtr h, uint mask, uint flags);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateJobObject(IntPtr a, string name);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int cls, ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION info, int size);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr proc);
  [DllImport("kernel32.dll", SetLastError = true)] static extern uint ResumeThread(IntPtr t);
  [DllImport("kernel32.dll", SetLastError = true)] static extern uint WaitForSingleObject(IntPtr h, uint ms);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetExitCodeProcess(IntPtr h, out uint code);

  const uint EXTENDED_STARTUPINFO_PRESENT = 0x80000, CREATE_SUSPENDED = 0x4, CREATE_UNICODE_ENVIRONMENT = 0x400;
  const int STARTF_USESTDHANDLES = 0x100;
  const uint PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES = 0x20009;
  const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000;
  const int HRESULT_ALREADY_EXISTS = unchecked((int)0x800700B7);

  static IntPtr ContainerSid(string name) {
    IntPtr sid;
    int hr = CreateAppContainerProfile(name, name, "DROPs agent command sandbox", IntPtr.Zero, 0, out sid);
    if (hr == HRESULT_ALREADY_EXISTS) hr = DeriveAppContainerSidFromAppContainerName(name, out sid);
    if (hr != 0) throw new Exception("AppContainer profile failed: 0x" + hr.ToString("X8"));
    return sid;
  }

  // Grants the container Modify on a folder (inherited by everything inside it), once.
  static void Grant(string dir, SecurityIdentifier sid) {
    var info = new DirectoryInfo(dir);
    var acl = info.GetAccessControl(AccessControlSections.Access);
    foreach (FileSystemAccessRule r in acl.GetAccessRules(true, false, typeof(SecurityIdentifier))) {
      if (r.IdentityReference.Equals(sid) && r.AccessControlType == AccessControlType.Allow &&
          (r.FileSystemRights & FileSystemRights.Modify) == FileSystemRights.Modify &&
          (r.InheritanceFlags & (InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit)) == (InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit)) return;
    }
    acl.AddAccessRule(new FileSystemAccessRule(sid, FileSystemRights.Modify | FileSystemRights.Synchronize,
      InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
    info.SetAccessControl(acl);
  }


  public static int Main(string[] args) {
    try {
      if (args.Length == 2 && args[0] == "--delete") return DeleteAppContainerProfile(args[1]) == 0 ? 0 : 1;
      if (args.Length != 5) { Console.Error.WriteLine("drops sandbox: bad arguments"); return 125; }
      string name = args[0]; bool net = args[1] == "1"; string cwd = args[2];
      string cmdline = Encoding.UTF8.GetString(Convert.FromBase64String(args[4]));
      IntPtr sidPtr = ContainerSid(name);
      var sid = new SecurityIdentifier(sidPtr);
      foreach (var g in args[3].Split('|')) if (g.Length > 0) Grant(g, sid);

      // Network: an AppContainer with no capabilities cannot open internet or LAN connections.
      int capCount = net ? 2 : 0;
      int sa = Marshal.SizeOf(typeof(SID_AND_ATTRIBUTES));
      IntPtr caps = IntPtr.Zero;
      if (net) {
        caps = Marshal.AllocHGlobal(sa * capCount);
        string[] capSids = { "S-1-15-3-1", "S-1-15-3-3" }; // internetClient, privateNetworkClientServer
        for (int i = 0; i < capCount; i++) {
          IntPtr cs; if (!ConvertStringSidToSid(capSids[i], out cs)) throw new Exception("capability SID");
          Marshal.StructureToPtr(new SID_AND_ATTRIBUTES { Sid = cs, Attributes = 4 /* SE_GROUP_ENABLED */ }, caps + i * sa, false);
        }
      }
      var sc = new SECURITY_CAPABILITIES { AppContainerSid = sidPtr, Capabilities = caps, CapabilityCount = (uint)capCount };
      IntPtr scPtr = Marshal.AllocHGlobal(Marshal.SizeOf(sc));
      Marshal.StructureToPtr(sc, scPtr, false);

      IntPtr size = IntPtr.Zero;
      InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref size);
      IntPtr list = Marshal.AllocHGlobal(size);
      if (!InitializeProcThreadAttributeList(list, 1, 0, ref size)) throw new Exception("attribute list: " + Marshal.GetLastWin32Error());
      if (!UpdateProcThreadAttribute(list, 0, (IntPtr)PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, scPtr, (IntPtr)Marshal.SizeOf(sc), IntPtr.Zero, IntPtr.Zero))
        throw new Exception("security capabilities: " + Marshal.GetLastWin32Error());

      var si = new STARTUPINFOEX();
      si.StartupInfo.cb = Marshal.SizeOf(typeof(STARTUPINFOEX));
      si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
      si.StartupInfo.hStdInput = GetStdHandle(-10);
      si.StartupInfo.hStdOutput = GetStdHandle(-11);
      si.StartupInfo.hStdError = GetStdHandle(-12);
      foreach (var h in new[] { si.StartupInfo.hStdInput, si.StartupInfo.hStdOutput, si.StartupInfo.hStdError })
        if (h != IntPtr.Zero && h != (IntPtr)(-1)) SetHandleInformation(h, 1, 1);
      si.lpAttributeList = list;

      IntPtr job = CreateJobObject(IntPtr.Zero, null);
      var lim = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
      lim.Basic.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
      if (!SetInformationJobObject(job, 9, ref lim, Marshal.SizeOf(lim))) throw new Exception("job object: " + Marshal.GetLastWin32Error());

      PROCESS_INFORMATION pi;
      if (!CreateProcess(null, new StringBuilder(cmdline), IntPtr.Zero, IntPtr.Zero, true,
          EXTENDED_STARTUPINFO_PRESENT | CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT, IntPtr.Zero, cwd, ref si, out pi))
        throw new Exception("could not start the sandboxed command (error " + Marshal.GetLastWin32Error() + ")");
      if (!AssignProcessToJobObject(job, pi.hProcess)) throw new Exception("job assign: " + Marshal.GetLastWin32Error());
      ResumeThread(pi.hThread);
      WaitForSingleObject(pi.hProcess, 0xFFFFFFFF);
      uint code; GetExitCodeProcess(pi.hProcess, out code);
      return (int)code;
    } catch (Exception e) {
      Console.Error.WriteLine("drops sandbox: " + e.Message);
      return 125;
    }
  }
}
