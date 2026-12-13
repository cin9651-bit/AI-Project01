-- 資料夾自動整理.app 的原始碼（改完要重新 osacompile）
set py to "/opt/homebrew/bin/python3"
set tool to "/Users/victor/Downloads/AI Project01/資料夾自動整理/.organize.py"
set appTitle to "資料夾自動整理"

try
	set targetFolder to choose folder with prompt "選擇要從哪個資料夾開始整理（只會動這個資料夾裡面的東西）："
on error
	return
end try
set rootPath to POSIX path of targetFolder
if rootPath ends with "/" and rootPath is not "/" then set rootPath to text 1 thru -2 of rootPath

set optTop to "只整理這一層的散落檔案（子資料夾不動）"
set optAll to "連同所有子資料夾裡的檔案一起歸類"
set optUndo to "復原這個資料夾上一次的整理"
set picked to choose from list {optTop, optAll, optUndo} with title appTitle with prompt "資料夾：" & rootPath & return & return & "要怎麼整理？" default items {optTop}
if picked is false then return
set picked to item 1 of picked

try
	if picked is optUndo then
		display dialog "確定要把「" & rootPath & "」上一次整理搬動的檔案全部搬回原位？" with title appTitle buttons {"取消", "復原"} default button "復原" cancel button "取消"
		set msg to do shell script quoted form of py & " " & quoted form of tool & " undo " & quoted form of rootPath & " --text"
		display notification "復原完成" with title appTitle sound name "Ping"
		display dialog msg with title appTitle buttons {"好"} default button "好"
		return
	end if

	if picked is optTop then
		set modeArg to "top"
	else
		set modeArg to "all"
	end if
	set previewPath to "/tmp/整理預覽-" & (do shell script "date +%H%M%S") & ".xlsx"
	set summary to do shell script quoted form of py & " " & quoted form of tool & " plan " & quoted form of rootPath & " --mode " & modeArg & " --preview " & quoted form of previewPath & " --text"
	if summary starts with "沒有需要整理" then
		display dialog summary with title appTitle buttons {"好"} default button "好"
		return
	end if

	set answer to button returned of (display dialog summary & return & return & "還沒有搬動任何檔案。" with title appTitle buttons {"取消", "看預覽清單", "開始整理"} default button "開始整理" cancel button "取消")
	if answer is "看預覽清單" then
		do shell script "open " & quoted form of previewPath
		display dialog "預覽清單已打開，看完後決定：" & return & return & summary with title appTitle buttons {"取消", "開始整理"} default button "開始整理" cancel button "取消"
	end if

	set result_msg to do shell script quoted form of py & " " & quoted form of tool & " run " & quoted form of rootPath & " --mode " & modeArg & " --text"
	display notification "整理完成" with title appTitle sound name "Ping"
	set done to button returned of (display dialog result_msg with title appTitle buttons {"打開整理目錄", "打開資料夾", "好"} default button "好")
	if done is "打開整理目錄" then
		do shell script "open " & quoted form of (rootPath & "/整理目錄.xlsx")
	else if done is "打開資料夾" then
		do shell script "open " & quoted form of rootPath
	end if
on error errMsg number errNum
	if errNum is -128 then return
	display dialog "沒有整理任何檔案：" & return & return & errMsg with title appTitle buttons {"好"} default button "好" with icon caution
end try
