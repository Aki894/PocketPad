using System.Text.Json;
using System.Text.Json.Serialization;
using Nefarius.ViGEm.Client;
using Nefarius.ViGEm.Client.Exceptions;
using Nefarius.ViGEm.Client.Targets;
using Nefarius.ViGEm.Client.Targets.Xbox360;

namespace PocketPad.WinPadHelper;

internal sealed class FrameMessage
{
    [JsonPropertyName("axes")]
    public AxesPayload? Axes { get; set; }

    [JsonPropertyName("dpad")]
    public string[]? Dpad { get; set; }

    [JsonPropertyName("buttons")]
    public string[]? Buttons { get; set; }
}

internal sealed class AxesPayload
{
    [JsonPropertyName("lx")]
    public double Lx { get; set; }

    [JsonPropertyName("ly")]
    public double Ly { get; set; }

    [JsonPropertyName("rx")]
    public double Rx { get; set; }

    [JsonPropertyName("ry")]
    public double Ry { get; set; }

    [JsonPropertyName("lt")]
    public double Lt { get; set; }

    [JsonPropertyName("rt")]
    public double Rt { get; set; }
}

internal static class Program
{
    private static readonly (string Name, Xbox360Button Button)[] ButtonMap =
    [
        ("LeftShoulder", Xbox360Button.LeftShoulder),
        ("West", Xbox360Button.X),
        ("North", Xbox360Button.Y),
        ("East", Xbox360Button.B),
        ("South", Xbox360Button.A),
        ("RightShoulder", Xbox360Button.RightShoulder),
        ("LeftStickClick", Xbox360Button.LeftThumb),
        ("RightStickClick", Xbox360Button.RightThumb),
        ("Back", Xbox360Button.Back),
        ("Start", Xbox360Button.Start),
        ("Guide", Xbox360Button.Guide),
    ];

    private static readonly (string Name, Xbox360Button Button)[] DpadMap =
    [
        ("DpadUp", Xbox360Button.Up),
        ("DpadDown", Xbox360Button.Down),
        ("DpadLeft", Xbox360Button.Left),
        ("DpadRight", Xbox360Button.Right),
    ];

    public static int Main(string[] args)
    {
        if (args.Contains("--check"))
        {
            return RunCheck();
        }

        if (args.Contains("--feed"))
        {
            return RunFeed();
        }

        Console.Error.WriteLine("Usage: win-pad-helper.exe [--check | --feed]");
        return 2;
    }

    private static int RunCheck()
    {
        try
        {
            using var client = new ViGEmClient();
            Console.WriteLine(JsonSerializer.Serialize(new
            {
                ready = true,
                driver = "ViGEmBus",
                device = "Xbox 360"
            }));
            return 0;
        }
        catch (VigemBusNotFoundException ex)
        {
            Console.WriteLine(JsonSerializer.Serialize(new
            {
                ready = false,
                driver = "ViGEmBus",
                reason = "driver_missing",
                error = ex.Message
            }));
            return 1;
        }
        catch (Exception ex)
        {
            Console.WriteLine(JsonSerializer.Serialize(new
            {
                ready = false,
                driver = "ViGEmBus",
                reason = "driver_error",
                error = ex.Message
            }));
            return 1;
        }
    }

    private static int RunFeed()
    {
        ViGEmClient? client = null;
        IXbox360Controller? controller = null;
        var stopping = 0;

        void Cleanup()
        {
            if (Interlocked.Exchange(ref stopping, 1) != 0)
            {
                return;
            }

            if (controller is not null)
            {
                try
                {
                    ZeroController(controller);
                    controller.Disconnect();
                }
                catch
                {
                    // Ignore disconnect errors during shutdown.
                }
            }

            client?.Dispose();
        }

        Console.CancelKeyPress += (_, e) =>
        {
            e.Cancel = true;
            Cleanup();
            Environment.Exit(0);
        };

        AppDomain.CurrentDomain.ProcessExit += (_, _) => Cleanup();

        try
        {
            client = new ViGEmClient();
            controller = client.CreateXbox360Controller();
            controller.AutoSubmitReport = false;
            controller.Connect();
            ZeroController(controller);

            Console.WriteLine("{\"ready\":true,\"device\":\"Xbox 360\"}");
            Console.Out.Flush();

            string? line;
            while (Volatile.Read(ref stopping) == 0 && (line = Console.ReadLine()) is not null)
            {
                if (string.IsNullOrWhiteSpace(line))
                {
                    continue;
                }

                FrameMessage? frame;
                try
                {
                    frame = JsonSerializer.Deserialize<FrameMessage>(line);
                }
                catch (JsonException)
                {
                    continue;
                }

                if (frame is null)
                {
                    continue;
                }

                ApplyFrame(controller, frame);
            }

            return 0;
        }
        catch (VigemBusNotFoundException ex)
        {
            Console.Error.WriteLine(JsonSerializer.Serialize(new
            {
                ready = false,
                reason = "driver_missing",
                error = ex.Message
            }));
            return 1;
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine(JsonSerializer.Serialize(new
            {
                ready = false,
                reason = "feed_error",
                error = ex.Message
            }));
            return 1;
        }
        finally
        {
            Cleanup();
        }
    }

    private static void ZeroController(IXbox360Controller controller)
    {
        controller.SetAxisValue(Xbox360Axis.LeftThumbX, 0);
        controller.SetAxisValue(Xbox360Axis.LeftThumbY, 0);
        controller.SetAxisValue(Xbox360Axis.RightThumbX, 0);
        controller.SetAxisValue(Xbox360Axis.RightThumbY, 0);
        controller.SetSliderValue(Xbox360Slider.LeftTrigger, 0);
        controller.SetSliderValue(Xbox360Slider.RightTrigger, 0);

        foreach (var (_, button) in DpadMap)
        {
            controller.SetButtonState(button, false);
        }

        foreach (var (_, button) in ButtonMap)
        {
            controller.SetButtonState(button, false);
        }

        controller.SubmitReport();
    }

    private static void ApplyFrame(IXbox360Controller controller, FrameMessage frame)
    {
        var axes = frame.Axes ?? new AxesPayload();
        controller.SetAxisValue(Xbox360Axis.LeftThumbX, ClampShort(axes.Lx));
        controller.SetAxisValue(Xbox360Axis.LeftThumbY, ClampShort(axes.Ly));
        controller.SetAxisValue(Xbox360Axis.RightThumbX, ClampShort(axes.Rx));
        controller.SetAxisValue(Xbox360Axis.RightThumbY, ClampShort(axes.Ry));
        controller.SetSliderValue(Xbox360Slider.LeftTrigger, ClampByte(axes.Lt));
        controller.SetSliderValue(Xbox360Slider.RightTrigger, ClampByte(axes.Rt));

        var dpadSet = frame.Dpad is { Length: > 0 }
            ? new HashSet<string>(frame.Dpad, StringComparer.Ordinal)
            : null;
        foreach (var (name, button) in DpadMap)
        {
            controller.SetButtonState(button, dpadSet is not null && dpadSet.Contains(name));
        }

        var buttonSet = frame.Buttons is { Length: > 0 }
            ? new HashSet<string>(frame.Buttons, StringComparer.Ordinal)
            : null;
        foreach (var (name, button) in ButtonMap)
        {
            controller.SetButtonState(button, buttonSet is not null && buttonSet.Contains(name));
        }

        controller.SubmitReport();
    }

    private static short ClampShort(double value)
    {
        if (double.IsNaN(value) || double.IsInfinity(value))
        {
            return 0;
        }

        var clamped = Math.Clamp(value, short.MinValue, short.MaxValue);
        return (short)Math.Round(clamped);
    }

    private static byte ClampByte(double value)
    {
        if (double.IsNaN(value) || double.IsInfinity(value))
        {
            return 0;
        }

        var clamped = Math.Clamp(value, byte.MinValue, byte.MaxValue);
        return (byte)Math.Round(clamped);
    }
}
