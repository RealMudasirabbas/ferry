' Runs paste.ps1 without flashing a console window. Used by the right-click "Paste with Ferry".
' Argument: the folder to paste into.
Dim dir, here, sh
If WScript.Arguments.Count = 0 Then WScript.Quit 1
dir = WScript.Arguments(0)
' "D:\" would end in \" on the command line, which reads as an escaped quote; "D:\." means the same folder.
If Right(dir, 1) = "\" Then dir = dir & "."
here = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName)
Set sh = CreateObject("WScript.Shell")
sh.Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -STA -WindowStyle Hidden -File """ & here & "\paste.ps1"" """ & dir & """", 0, False
