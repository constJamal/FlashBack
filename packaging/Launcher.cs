using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("Flashback")]
[assembly: AssemblyProduct("Flashback")]
#if UPGRADE_FIXTURE
[assembly: AssemblyVersion("0.9.0.0")]
[assembly: AssemblyFileVersion("0.9.0.0")]
#else
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]
#endif

public static class Launcher {
#if UPGRADE_FIXTURE
    const string Version = "0.9.0";
#else
    const string Version = "1.0.0";
#endif
    const string Marker = "flashback-install-v1";
    static string Local { get { return Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData); } }
    static string Install { get { return Path.Combine(Local, "Programs", "Flashback"); } }
    static string Self { get { return Assembly.GetExecutingAssembly().Location; } }
    static string Hash(string value) {
        using (var sha = SHA256.Create()) return BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(value.ToLowerInvariant()))).Replace("-", "").ToLowerInvariant();
    }
    static string Quote(string s) {
        var b = new StringBuilder("\""); int slashes = 0;
        foreach (char c in s) {
            if (c == '\\') { slashes++; continue; }
            if (c == '"') { b.Append('\\', slashes * 2 + 1); b.Append(c); }
            else { b.Append('\\', slashes); b.Append(c); }
            slashes = 0;
        }
        b.Append('\\', slashes * 2); return b.Append('"').ToString();
    }
    static Process Start(string file, string[] args, bool node) {
        var info = new ProcessStartInfo(file);
        info.UseShellExecute = false;
        info.Arguments = String.Join(" ", Array.ConvertAll(args, Quote));
        if (node) info.EnvironmentVariables["ELECTRON_RUN_AS_NODE"] = "1";
        else info.EnvironmentVariables.Remove("ELECTRON_RUN_AS_NODE");
        return Process.Start(info);
    }
    static void Extract(string target) {
        Directory.CreateDirectory(target);
        using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("Flashback.Payload.zip"))
        using (var zip = new ZipArchive(stream, ZipArchiveMode.Read)) {
            string prefix = Path.GetFullPath(target).TrimEnd('\\') + "\\";
            foreach (var entry in zip.Entries) {
                string dest = Path.GetFullPath(Path.Combine(target, entry.FullName.Replace('/', '\\')));
                if (!dest.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) throw new IOException("Invalid package path.");
                if (entry.FullName.EndsWith("/")) { Directory.CreateDirectory(dest); continue; }
                Directory.CreateDirectory(Path.GetDirectoryName(dest));
                using (var input = entry.Open()) using (var output = new FileStream(dest, FileMode.CreateNew, FileAccess.Write)) input.CopyTo(output);
            }
        }
    }
    static void RemoveOwn(string path, string marker) {
        if (!Directory.Exists(path)) return;
        CheckTree(path);
        if (!File.Exists(Path.Combine(path, marker))) throw new IOException("Unrecognized installation.");
        Directory.Delete(path, true);
    }
    static void CheckTree(string path) {
        if ((File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0) throw new IOException("Linked installation.");
        if (Directory.Exists(path)) foreach (string child in Directory.GetFileSystemEntries(path)) CheckTree(child);
    }
    static string Shortcut { get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "Flashback.lnk"); } }
    static void MakeShortcut() {
        Directory.CreateDirectory(Path.GetDirectoryName(Shortcut));
        var shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
        dynamic shortcut = ((dynamic)shell).CreateShortcut(Shortcut);
        shortcut.TargetPath = Path.Combine(Install, "Flashback.exe");
        shortcut.WorkingDirectory = Install;
        shortcut.IconLocation = Path.Combine(Install, "Flashback.exe") + ",0";
        shortcut.Save();
    }
    static void RegistryEntry(bool remove) {
        const string key = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\Flashback";
        if (remove) { Registry.CurrentUser.DeleteSubKeyTree(key, false); return; }
        using (var k = Registry.CurrentUser.CreateSubKey(key)) {
            k.SetValue("DisplayName", "Flashback"); k.SetValue("DisplayVersion", Version);
            k.SetValue("DisplayIcon", Path.Combine(Install, "Flashback.exe"));
            k.SetValue("UninstallString", Quote(Path.Combine(Install, "Flashback-Uninstall.exe")));
        }
    }
    [STAThread]
    public static int Main(string[] args) {
        try {
            if (args.Length == 1 && args[0] == "--verify") {
                using (var s = Assembly.GetExecutingAssembly().GetManifestResourceStream("Flashback.Payload.zip")) {
                    if (s == null) return 2;
                    using (var sha = SHA256.Create()) return BitConverter.ToString(sha.ComputeHash(s)).Replace("-", "").ToLowerInvariant() == Payload.Hash ? 0 : 2;
                }
            }
#if PORTABLE
            bool verifyLaunch = Array.Exists(args, a => a.StartsWith("--remote-debugging-port=", StringComparison.Ordinal));
            if (verifyLaunch) Console.Error.WriteLine("launcher: preparing runtime");
            string cache = Path.Combine(Local, "Flashback", "portable-cache", Hash(Self + Payload.Hash));
            string core = Path.Combine(cache, "FlashbackCore.exe");
            if (!File.Exists(core)) {
                string temp = cache + ".pending-" + Guid.NewGuid().ToString("N");
                try {
                    Directory.CreateDirectory(temp);
                    File.WriteAllText(Path.Combine(temp, Marker), Payload.Hash);
                    Extract(temp);
                    Directory.CreateDirectory(Path.GetDirectoryName(cache));
                    try { Directory.Move(temp, cache); } catch (IOException) { if (!File.Exists(core)) throw; }
                } finally { if (Directory.Exists(temp)) RemoveOwn(temp, Marker); }
            }
            if (args.Length > 0 && args[0] == "--cli") {
                var cli = new string[args.Length + 1];
                cli[0] = Path.Combine(cache, "resources", "app", "out", "main", "flashback-cli.js");
                Array.Copy(args, 1, cli, 1, args.Length - 1);
                Array.Resize(ref cli, args.Length);
                using (var p = Start(core, cli, true)) { p.WaitForExit(); return p.ExitCode; }
            }
            if (verifyLaunch) Console.Error.WriteLine("launcher: starting runtime");
            using (var p = Start(core, args, false)) {
                if (args.Length > 0 && args[0] == "--maintenance-uninstall") { p.WaitForExit(); return p.ExitCode; }
            }
            return 0;
#elif SETUP
            bool unattended = args.Length == 1 && args[0] == "--install";
            if (!unattended && MessageBox.Show("Install Flashback for this Windows user?", "Flashback Setup", MessageBoxButtons.OKCancel) != DialogResult.OK) return 2;
            string stage = Install + ".pending-" + Guid.NewGuid().ToString("N"), backup = Install + ".backup-" + Guid.NewGuid().ToString("N");
            Directory.CreateDirectory(stage); File.WriteAllText(Path.Combine(stage, Marker), "1");
            try {
                // Extract into a separate directory before replacing any installed files.
                string marker = Path.Combine(stage, Marker); File.Delete(marker);
                Extract(stage); File.WriteAllText(marker, "1");
                if (Directory.Exists(Install)) {
                    CheckTree(Install);
                    if (!File.Exists(Path.Combine(Install, Marker))) throw new IOException("Unrecognized installation.");
                    using (var check = Start(Path.Combine(Install, "Flashback.exe"), new string[] { "--maintenance-ready" }, false)) {
                        check.WaitForExit(); if (check.ExitCode != 0) throw new IOException("Close Flashback before installing an update.");
                    }
                    Directory.Move(Install, backup);
                }
                try { Directory.Move(stage, Install); }
                catch { if (Directory.Exists(backup)) Directory.Move(backup, Install); throw; }
                MakeShortcut(); RegistryEntry(false);
                if (Directory.Exists(backup)) RemoveOwn(backup, Marker);
            } finally { if (Directory.Exists(stage)) { File.WriteAllText(Path.Combine(stage, Marker), "1"); RemoveOwn(stage, Marker); } }
            if (!unattended) MessageBox.Show("Flashback is installed. Open it from the Start menu.", "Flashback Setup");
            return 0;
#elif UNINSTALL
            if (args.Length == 0 || (args.Length == 1 && args[0] == "--keep-history")) {
                bool keep = args.Length == 1;
                if (!keep && MessageBox.Show("Uninstall Flashback?", "Flashback", MessageBoxButtons.OKCancel) != DialogResult.OK) return 2;
                string worker = Path.Combine(Path.GetTempPath(), "Flashback-uninstall-" + Guid.NewGuid().ToString("N") + ".exe");
                File.Copy(Self, worker);
                using (var p = Start(worker, new string[] { keep ? "--worker-keep" : "--worker", Process.GetCurrentProcess().Id.ToString() }, false)) { }
                // The installed executable must exit before the worker removes it.
                return 0;
            }
            int parentId;
            if (args.Length != 2 || (args[0] != "--worker" && args[0] != "--worker-keep") ||
                !Int32.TryParse(args[1], out parentId) || !File.Exists(Path.Combine(Install, Marker))) return 2;
            try { using (var parent = Process.GetProcessById(parentId)) { if (!parent.WaitForExit(30000)) return 2; } }
            catch (ArgumentException) { }
            using (var p = Start(Path.Combine(Install, "Flashback.exe"), new string[] { "--maintenance-uninstall", args[0] == "--worker-keep" ? "--keep-history" : "--interactive" }, false)) {
                p.WaitForExit();
                if (p.ExitCode != 0) { Console.Error.WriteLine("uninstall: maintenance failed " + p.ExitCode); return p.ExitCode; }
            }
            string cache = Path.Combine(Local, "Flashback", "portable-cache", Hash(Path.Combine(Install, "Flashback.exe") + Payload.Hash));
            if (Directory.Exists(cache)) RemoveOwn(cache, Marker);
            RemoveOwn(Install, Marker);
            if (File.Exists(Shortcut)) File.Delete(Shortcut);
            RegistryEntry(true); return 0;
#else
            return 2;
#endif
        } catch (Exception e) {
            if (Array.Exists(args, a => a == "--worker-keep" || a == "--worker"))
                Console.Error.WriteLine("uninstall failure: " + e.GetType().Name + " " + e.HResult);
            if (Array.Exists(args, a => a.StartsWith("--remote-debugging-port=", StringComparison.Ordinal))) {
                Console.Error.WriteLine("launcher failure: " + e.GetType().Name + " " + e.HResult);
                return 1;
            }
            if (Array.Exists(args, a => a == "--install" || a == "--keep-history" || a == "--worker-keep")) return 1;
            MessageBox.Show("Flashback could not finish: " + e.Message, "Flashback", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }
}
