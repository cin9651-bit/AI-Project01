# 260803_Rework meeting範本

<details>
<summary>會議邀請 7/29</summary>

  Hi all,

  請派員參加會議討論rework process~

  謝謝

  1. 齊料日

  2. 返工站點

  3. 返工流程

  4. 退庫零件處理方式

  5. 返工費用
費用計算
掛帳部門

  6. 出貨目標
優先順序

  7. Other

</details>

<details>
<summary>會前確認</summary>

  會前先確認返工方式
Online還是Offline

  可以返工的站點有哪些
如果有多個正在不同站點的, 著重確認
1. KDK, Node階
2. turn in, End的Turn in
3. Repair

  更換零件是否有在Bom裡

  更換下來零件怎麼處理

  是否會影響到測試, 是否需要調測時間

  這期間有沒有FW更新

  掛帳單位先思考Root Cause是誰造成的
客戶：找業務
內部：找Sustaining PM

</details>

<details>
<summary>會前準備</summary>

  群組通知

</details>

<details>
<summary>範例Ivy meeting</summary>

  參加會議成員：IE PE QE RD PMC 產線

  是否開返工單取決
1. 於站點是否已經turn in 
2. 是返4字階(node)還是5字階(KDK)

  可以產線上Re就不用開返工單

</details>

<details>
<summary>DNP heatsink返工會議</summary>

  會議成員：
eddy.cj.chang (張家瑞 - MCT) [eddy.cj.chang@mitaccomputing.com](mailto:eddy.cj.chang@mitaccomputing.com); cl.chung (鍾兆良 - MCT) [cl.chung@mitaccomputing.com](mailto:cl.chung@mitaccomputing.com); [yiwen.li](http://yiwen.li/) (李憶雯 - MCT) [yiwen.li@mitaccomputing.com](mailto:yiwen.li@mitaccomputing.com); sumin.huang (黃舒民 - MCT) [sumin.huang@mitaccomputing.com](mailto:sumin.huang@mitaccomputing.com); [kevin.ke](http://kevin.ke/) (柯博順 - MCT) [kevin.ke@mitaccomputing.com](mailto:kevin.ke@mitaccomputing.com); [may.su](http://may.su/) (蘇玫瑄 - MCT) [may.su@mitaccomputing.com](mailto:may.su@mitaccomputing.com); [michelle.mx](http://michelle.mx/) (翁美仙 - MCT);mason25.chen (陳浩元 - MCT) [mason25.chen@mitaccomputing.com](mailto:mason25.chen@mitaccomputing.com); mems.yen (顏志成 - MCT) [mems.yen@mitaccomputing.com](mailto:mems.yen@mitaccomputing.com); iris.ch.liao (廖彩慧 - MCT) [iris.ch.liao@mitaccomputing.com](mailto:iris.ch.liao@mitaccomputing.com); giselle.pan (潘文瑜 - MCT) [giselle.pan@mitaccomputing.com](mailto:giselle.pan@mitaccomputing.com); [yintung.li](http://yintung.li/) (黎殷彤 - MCT) [yintung.li@mitaccomputing.com](mailto:yintung.li@mitaccomputing.com)
irene, cindy.chen (成玉紅 - MSL)
annie
stone

  Hi all,

  請派員參加會議討論rework process~

  謝謝

  返工內容

  附上EC表格, 受影響料號, SFCS站點數量都寫清楚

  1. 物料甚麼時候到, 問OFD, 可能還沒辦法給出交期
Heatsink

  2. 返工流程
5262C5360167 / PHHA26070013A共6台已組6台
5262C5360166 / PHHA26070015A 共6台已組6台
5262C5360165 / PHHA26070014A 共23台已組14台，剩餘在Node階
確認node 階turn in但還沒end turn in(存倉)的返到哪邊
返工站點
強調有拆裝過程, 要重測
CST、EST, 如果沒問題就正常測試

  3. 出貨目標
優先順序

  4. 返工費用
需請IE評估, 如果做過可以先給, 如果沒做過可以rework完提供
請IE算返工費用, 問Sustaining PM費用誰負擔

  5. Other

</details>

<details>
<summary>會議記錄</summary>

  Hi All,

  會議記錄如下，如有疑問請提出，謝謝。

  返工內容如下1.組裝Heatsink2.組螺絲

  | 欄1 | 欄2 | 欄3 |

  | --- | --- | --- |

  | **ECN NO.** | **ECN SUBJECT** | **ECN URL link** |

  | C424260044 | 1.Subject: modify MDSG L9 system BOM. | C424260044 EC EBU/TBU candy.wu 吳彥瑩 UNDERREVIEW |

  |  |  |  |

  |  | (1) DNP 402969-03-01, 402968-01-01, 402967-01-01: 4162C5360271, 4162C5360272, 4162C5360273, add D50DNP2MHSVAC AC Heatsink KIT 5416C5360035 ：FRU-TF-ACCESSORY KIT;SBU,L9 common parts for D50DNP2MHSVAC node,HOU,Denali Pass x1pc.
(2) FCP L6 (M50FCP1UR204, M50FCP2UR208, M50FCP1UR212, M50FCP2UR312): 4162C5140141, 4162C5140151, 4162C5140138, 4162C5140160, 4162C5140140, 4162C5140150, 4162C5140156, 5262C5140497, 5262C5140498, 5262C5140500, 5262C5140501, 5262C5140517, 5262C5140518, 5262C5140519, 5262C5140520, 5262C5140521, 5262C5140522, 5262C5140525, 5262C5140526, add screw 371000000346： HF-SCREW;SBU,Oregon,G21206-001,#6-32,L3.75MM,PHILLIPS#2,STEEL,WCP x2pcs. |  |

  |  |  |  |

  |  | 3.Action: Phase in type:~~ Next MO (SP)~~WIP(System)導入以下工單
5262C5360167 / PHHA26070013A, PHHA26070013B
5262C5360166 / PHHA26070015A, PHHA26070015B
5262C5360165 / PHHA26070014A ,PHHA26070014B |  |

  討論事項：

  1. 齊料日Heatsink：9/2(三)到料OFD通知àAR: CindyIQC檢驗散熱器LabelàAR: Stone, QE

  2. 返工流程
5262C5360167 / PHHA26070013A 共6台已組6台(其中2台在repair須先repair out) 5262C5360166 / PHHA26070015A 共6台已組6台
5262C5360165 / PHHA26070014A 共23台已組14台(其中4台在repair須先repair out)，剩餘在Node階返工站點：Node：PI cosmetic1, KDK：PI inner after assembly
因有拆裝須重測CST、EST, 依照正常流程測試

  3. 出貨目標：9/9(三)(力保35台全部出)
優先順序
順序一、5262C5360167*6
順序二、5262C5360166*6
順序三、5262C5360165*23

  4. 返工費用IE提供返工費用àAR: [@may.su (蘇玫瑄 - MCT)](mailto:may.su@mitaccomputing.com)
返工費用掛帳單位確認àAR: [@eddy.cj.chang (張家瑞 - MCT)](mailto:eddy.cj.chang@mitaccomputing.com), [@michael_lin (林嘉銘 - MCT)](mailto:michael_lin@mitaccomputing.com)

  5. 若測試Fail, 先更換Heatsink

</details>
