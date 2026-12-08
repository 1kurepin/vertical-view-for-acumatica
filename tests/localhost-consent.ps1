param(
    [Parameter(Mandatory)][int]$BrowserPid,
    [Parameter(Mandatory)][ValidateSet('Allow','Deny')][string]$Decision
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$invoked = $false
$until = [DateTime]::UtcNow.AddSeconds(10)
do {
    $process = Get-Process -Id $BrowserPid -ErrorAction Stop
    $process.Refresh()
    if ($process.ProcessName -ne 'chrome') { throw 'The runner no longer owns a Chrome process.' }
    if ($process.MainWindowHandle -ne 0) {
        $root = [System.Windows.Automation.AutomationElement]::FromHandle($process.MainWindowHandle)
        $visible = @($root.FindAll([System.Windows.Automation.TreeScope]::Descendants,
            [System.Windows.Automation.Condition]::TrueCondition) | Where-Object { -not $_.Current.IsOffscreen })
        $prompt = @($visible | Where-Object { $_.Current.Name -ceq '"Vertical View" has requested additional permissions.' -and
            $_.Current.ControlType -eq [System.Windows.Automation.ControlType]::Window })
        $permission = @($visible | Where-Object { $_.Current.Name -ceq 'Read and change your data on localhost' })
        $button = @($visible | Where-Object { $_.Current.Name -ceq $Decision -and
            $_.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button })
        if ($invoked -and $prompt.Count -eq 0) { exit 0 }
        if (!$invoked -and $prompt.Count -eq 1 -and $permission.Count -eq 1 -and $button.Count -eq 1 -and $button[0].Current.IsEnabled) {
            $button[0].GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
            $invoked = $true
        }
    }
    Start-Sleep -Milliseconds 200
} while ([DateTime]::UtcNow -lt $until)
throw 'The extension consent dialog for localhost was unavailable in the runner-owned window.'
