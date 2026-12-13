# TCAP Projec Execution Review #1
(conversation id: 2982，共 1 封，2026-08-20)

## 2026-08-20 12:51｜收件匣
寄件者：vicky.yang (楊綺玉 - MCT) <vicky.yang@mitaccomputing.com>
收件者：jun.hao.chou (周俊豪 - MCT) <jun.hao.chou@mitaccomputing.com>; seido.tang (唐利欣 - MCT) <seido.tang@mitaccomputing.com>; luke.liu1 (劉士玄 - MCT) <luke.liu1@mitaccomputing.com>; yan.bin (陳彥彬 - MCT) <yan.bin@mitaccomputing.com>; vicky.fan (范祖綺 - MCT) <vicky.fan@mitaccomputing.com>; HOU_BFT_PE <HOU_BFT_PE@mic.com.tw>; HOU_BFT TE <HOU_BFT_TE@mic.com.tw>
CC：df.chung (鍾達芳 - MCT) <DF.Chung@mic.com.tw>; chester.hwang (黃士哲 - MCT) <chester.hwang@mitaccomputing.com>; mido.kao (高慶昇 - MCT) <mido.kao@mitaccomputing.com>; chiatung.chen (陳家棟 - MCT) <chiatung.chen@mitaccomputing.com>; HOU_PMC_PMP <HOU_PMC@mic.com.tw>; linda.huan (黃秀瓊 - MSL) <Linda.Huan@mic.com.tw>; wen.chung (鍾雅雯 - MCT) <wen.chung@mitaccomputing.com>; cl.chung (鍾兆良 - MCT) <cl.chung@mitaccomputing.com>; simon.chung (鍾耀增 - MIC) <Simon.Chung@mic.com.tw>; leon.chung (鍾禮壕 - MIC) <leon.chung@mic.com.tw>; lei.qiu (邱磊 - MIH) <lei.qiu@mic.com.tw>
附件：image001.png; image002.png; image003.png; image004.png

Hi All
Thank you everyone for joining the project briefing. Please find the MM below
2026-09-29 13:30 ~14:30
專案 執行進度
檢視會議
,
再請
PE /TE
同仁 幫忙列席
Review
A.R
1. OTS -Jungle
-
於系統進行
CT /FPY Allowance / suggested shipment date
參數調整
,
確認重新運算是否符合需求
, Fig1,Fig2
- CR:
與
PMP
同仁 共同試用後
,
總結 適合
OFD
的報表邏輯
2. CM-Seido
-
於系統進行
CT /FPY Allowance / suggested shipment date
參數調整
,
確認重新運算是否符合需求
-CR:
增加欄位
:
顯示缺損機台 對應
TCAP
設備所需總金額
,
對應
-CR:
針對即將發生
demand ,
告警已綁定機台
lifecycle
到期設備
(Mail : TCAP Replacement Reminder – Lifecycle Expired)
3. TE -Luke / Yanbin
CR:
盤點功能
:
新增
SFCS
機台
/
設備
綁定
資訊
,
年底於
TCAP
系統
,
可以一目了然
,  a.
大庫
, b.
線邊庫
(
產線保管人
), c.
機台
(
綁定設備
) ,
三類設備位置
Thanks
BR/Vicky
https://tcap.mic.com.tw/
Fig1
Fig2
-----Original Appointment-----
From:
vicky.yang (
楊綺玉
- MCT)
Sent:
Tuesday, August 11, 2026 4:44 PM
To:
vicky.yang (
楊綺玉
- MCT); HOU_BFT_PE; luke.liu1 (
劉士玄
- MCT); yan.bin (
陳彥彬
- MCT); HOU_PMC_PMP; wen.chung (
鍾雅雯
- MCT); cl.chung (
鍾兆良
- MCT); dora.wu (
吳玉鈴
- MCT); yvonne.li (
黎殷
- MSL); simon.chung (
鍾耀增
- MIC); leon.chung (
鍾禮壕
- MIC); lei.qiu (
邱磊
- MIH); jackie.zhang (
張良
- MIH); linda.huang (
黃昱卿
- MCT); wenty.deng (
鄧秋琴
- MSL); linda.huan (
黃秀瓊
- MSL); mido.kao (
高慶昇
- MCT)
Cc:
jt.chen (
陳錦堂
- MIC); james.yang1 (
楊曜嘉
- MCT); jim.kuo (
郭嘉晉
- MIC); hannah.tai (
戴子晴
- MCT); hsuanyu.chen (
陳宣妤
- MCT); jeffery.jhong (
鍾旻育
- MCT); jessie.ho (
何桂甄
- MCT); paxon.chou (
周家祥
- MCT); sophia.kong (
江芊嬅
- MCT)
Subject:
TCAP Project Overview
When:
2026
年
8
月
18
日星期二
下午
02:00-
下午
03:00 (UTC+08:00)
台北。
Where:
Microsoft Teams
會議
Hi All,
08.18(
二
) 14:00
利用
PE
周會時間 舉辦
TCAP
專案說明
Session
A
and Session
B
A
.
TCAP Shortage Alert –
運算說明與討論
l
根據
Demand
預估
BFT
機台
(Fixtures)
所需數量
,
Fig1
-
結合 【
Actual
】
ISS Scheduled Demand +
【
Forecast
】
OFD Action Memo Forecast Demand,
估算所需機台站數
-
採用 【
SFCS Actual Production
】
,
【
ISS Scheduled Orders
】
and
【
MPS Demand Distribution
】
3
個系統資料
,
估算機台分配
-
參數 【
ERP MVA
】 參考
ERP MVA
設定
,
不須人為 手動上傳基礎資料
,
同時允許
PE
微調參數
,
重新運算和預估
l
TCAP
設備安全水位告警
,
Fig2
-
結合 庫存管理
,
安全水位設定
,
機台綁定設備使用次數
,
每周告警 相關設備庫存是否充足
l
TCAP
設備每日投產
,
更換提醒
-
結合
SFCS
實際設備使用次數
,
排產工單數量
,
前置提醒 設備更換需求
B
. TCAP Inventory Management (PE,TE(Luke, Yanbin))
l
有效管理
TCAP
設備
(
此為
HOU
第一套設備管理系統
,
未來亦可沿用其他小型設備管理
)
l
盤點需求
Thanks
BR/Vicky
Fig1
Fig2
________________________________________________________________________________
Microsoft Teams
會議
加入
:
https://teams.microsoft.com/meet/473937916952824?p=CRwA9QKAv7OaQSH93k
會議識別碼
:
473 937 916 952 824
密碼
:
uo2Rc2dv
需要協助嗎
?
|
系統參考
針對召集人
:
會議選項
________________________________________________________________________________

---
