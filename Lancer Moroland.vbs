' Lance le launcher sans afficher de fenêtre de commande.
Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName)
sh.Run "cmd /c node_modules\electron\dist\electron.exe .", 0, False
