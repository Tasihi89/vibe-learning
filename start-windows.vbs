Option Explicit
Dim shell, files, root, node, command
Set shell = CreateObject("WScript.Shell")
Set files = CreateObject("Scripting.FileSystemObject")
root = files.GetParentFolderName(WScript.ScriptFullName)
node = files.BuildPath(root, "_node\node.exe")
If Not files.FileExists(node) Then
  MsgBox "Node.js runtime is missing. Run install-windows.ps1 again.", 16, "Vibe Learning"
  WScript.Quit 1
End If
shell.CurrentDirectory = root
command = Chr(34) & node & Chr(34) & " " & Chr(34) & files.BuildPath(root, "launch-windows.mjs") & Chr(34)
shell.Run command, 0, False
