param([string]$PipeName, [int]$ParentId, [int]$ResponseSeconds = 23)
$ErrorActionPreference = 'Stop'
$assembly = Join-Path $PSScriptRoot 'flashback-pipe.dll'
if (Test-Path -LiteralPath $assembly -PathType Leaf) {
    Add-Type -Path $assembly
} else {
if ($MyInvocation.MyCommand.Name -ne 'pipe-broker.ps1') { exit 1 }
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.IO.Pipes;
using System.Diagnostics;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Threading;
using System.Threading.Tasks;

public static class FlashbackPipeBroker {
    static async Task ReadFull(Stream stream, byte[] bytes, CancellationToken token) {
        int offset = 0;
        var deadline = Stopwatch.StartNew();
        while (offset < bytes.Length) {
            int remaining = 1500 - (int)deadline.ElapsedMilliseconds;
            if (remaining <= 0) throw new TimeoutException();
            var read = stream.ReadAsync(bytes, offset, bytes.Length - offset, token);
            if (await Task.WhenAny(read, Task.Delay(remaining)) != read) throw new TimeoutException();
            int count = await read;
            if (count == 0) throw new EndOfStreamException();
            offset += count;
        }
    }
    public static async Task Run(string name, int parentId, int responseSeconds) {
        var sid = WindowsIdentity.GetCurrent().User;
        var security = new PipeSecurity();
        security.SetAccessRuleProtection(true, false);
        security.AddAccessRule(new PipeAccessRule(sid, PipeAccessRights.FullControl, AccessControlType.Allow));
        using (var pipe = new NamedPipeServerStream(name, PipeDirection.InOut, 1,
            PipeTransmissionMode.Byte, PipeOptions.Asynchronous, 4096, 4096, security)) {
            Console.Out.WriteLine("READY");
            Console.Out.Flush();
            while (true) {
                try { if (Process.GetProcessById(parentId).HasExited) return; } catch { return; }
                try {
                    using (var accept = new CancellationTokenSource(1000)) {
                        await pipe.WaitForConnectionAsync(accept.Token);
                    }
                } catch (OperationCanceledException) { continue; }
                try {
                    using (var timeout = new CancellationTokenSource(1500)) {
                        byte[] header = new byte[4];
                        await ReadFull(pipe, header, timeout.Token);
                        int length = BitConverter.ToInt32(header, 0);
                        if (length <= 0 || length > 16384) throw new IOException();
                        byte[] data = new byte[length];
                        await ReadFull(pipe, data, timeout.Token);
                        Console.Out.WriteLine(Convert.ToBase64String(data));
                        Console.Out.Flush();
                        var line = Task.Run(() => Console.In.ReadLine());
                        if (await Task.WhenAny(line, Task.Delay(TimeSpan.FromSeconds(responseSeconds))) != line) return;
                        string response = await line;
                        if (response == null) return;
                        byte[] result = Convert.FromBase64String(response);
                        if (result.Length > 16384) return;
                        using (var write = new CancellationTokenSource(1500)) {
                            byte[] size = BitConverter.GetBytes(result.Length);
                            byte[] frame = new byte[size.Length + result.Length];
                            Buffer.BlockCopy(size, 0, frame, 0, size.Length);
                            Buffer.BlockCopy(result, 0, frame, size.Length, result.Length);
                            await pipe.WriteAsync(frame, 0, frame.Length, write.Token);
                            await pipe.FlushAsync(write.Token);
                            var drained = Task.Run(() => pipe.WaitForPipeDrain());
                            if (await Task.WhenAny(drained, Task.Delay(1500)) != drained) return;
                            await drained;
                        }
                    }
                } catch { /* Drop malformed or disconnected clients. */ }
                finally { if (pipe.IsConnected) pipe.Disconnect(); }
            }
        }
    }
}
'@
}
try { [FlashbackPipeBroker]::Run($PipeName, $ParentId, $ResponseSeconds).GetAwaiter().GetResult() } catch { exit 1 }
