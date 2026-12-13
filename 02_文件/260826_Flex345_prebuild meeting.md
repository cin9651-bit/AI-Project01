# 260826_Flex345_prebuild meeting

<details>
<summary>流程</summary>

  工單開了

  control run table打開請大家

  對應料號
只有針對411B08900044的CPLD發FWEC
但應該是針對SA type的料 所以是411B08900044沒有發FWEC

  44跟48會放同一個sheet裡面

  EC FW→B089260010(411B08900044)已發CPLD FW, 需發FWCT EC(需含411B08900048+411B08900044)→AR:

  MiTAC sign key
板階要做甚麼嗎?
mayyun: FWCT 會是MiTAC sign key

  所以建新的Bom

  control run 只有type A, 不需要另貼type A label

  FAI請Q做

  Build schedule

  問Harry調測抓3天嗎

  Harry:HW有甚麼變更嗎?
Mayyun：BMC CPLD BIOS相關header
IVY:Harry這樣OK嗎, 有需要問甚麼嗎?
Harry想問跟之前Flex 345有甚麼差別嗎
tingyi:主要是FW差異
Harry:如果是這樣就OK

  Ivy：9/10出貨OK嗎, 

  Mayyun:明天跟客人開會確認

  Jungle：要發FWCT就一定會發EC

  BOM是HW的東西

  只要有BIOS BMC FW就

  Mayyun板階L6都有

  需另外補發L6 build plan
會另外開L6 sys prebuild meeting

</details>

<details>
<summary>會議記錄</summary>

  RE: Flex345 MB control run + Mitac sign key prebuild meeting

  Hi all,

  今天會議記錄如下，AR已標註黃底，請注意~

  謝謝

  1. WO如下

  2. Control run table如附

  3. EC FW à B089260010 (411B08900044)已發CPLD FW, **需發以下EC(需含411B08900048+411B08900044)** —AR: Mayyun, Josef (Due date: 8/27 before noon)

  4. **BIOS, BMC FW等此次需更新但尚未發的FW EC**

  5. **FWCT EC**

  6. Mitac sign key導入( 會包含在FWCT裡)

  7. Label: 此次不需另貼type A label

  8. FAI需提供—AR: Teresa

  9. Build schedule如下

  10. Target shipmen待與客戶確認是否需pull in—AR: Mayyun

  11. 需另外補發L6 build plan，再另外召開L6 prebuild meeting—AR: Judy, Ivy

  | 欄1 | 欄2 | 欄3 | 欄4 | 欄5 | 欄6 | 欄7 | 欄8 | 欄9 | 欄10 | 欄11 | 欄12 | 欄13 |

  | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |

  | PN | WO | Model | Qty | CTB date | Build date | HI+ AOI | AXI | ICT | Assembly | PE verification | BFT | Turn in |

  | 411B08900044 | PHDA2608609A PHDA2608609B | Flex345 MB | 5 | Ready | 8/31 | 9/1 | 9/2 | 9/2 | 9/3 | 9/3~9/7 | 9/8 | 9/9 |

  WO

  | 欄1 | 欄2 | 欄3 | 欄4 | 欄5 | 欄6 | 欄7 | 欄8 | 欄9 |

  | --- | --- | --- | --- | --- | --- | --- | --- | --- |

  | **Date** | **A/R** | **WO** | **PN#** | **Q'TY** | **Line** | **齊料** | **Model** | **備註** |

  | 8/25 | **Control run** | PHDA2608609A | 411B08900048 | 5 | SMT | 1. **Control run table 如附件**
2. 已齊料 | Flex345 MB | **Released** |

  | 8/25 | **Control run** | PHDA2608609B | 411B08900044 | 5 | PCB |  |  |  |

</details>

<details>
<summary>信 judy.chuang (莊佩錞 - MCT)</summary>

  Dear Ivy:

  L6 build plan如下圖。謝謝

  | 欄1 | 欄2 | 欄3 | 欄4 | 欄5 | 欄6 |

  | --- | --- | --- | --- | --- | --- |

  | PN | Description | Q'ty | Stage | PCB | 齊料日 |

  | 5412B0890033 | TF-BM;SBU,eBay,Flex345,L6 system,2U-17X2.5'',3rd Riser,(w/MB 411B08900050),(L5:432B08900012),w/CPU Carrier & PSU_06A & 2U_Riser1,rev MB,mitac signed key | 5 | MP | 庫存 | 8月28日 |

  Dear Ivy:

  L6 build plan如下圖。謝謝

  | 欄1 | 欄2 | 欄3 | 欄4 | 欄5 | 欄6 |

  | --- | --- | --- | --- | --- | --- |

  | PN | Description | Q'ty | Stage | PCB | 齊料日 |

  | 5412B0890033 | TF-BM;SBU,eBay,Flex345,L6 system,2U-17X2.5'',3rd Riser,(w/MB 411B08900050),(L5:432B08900012),w/CPU Carrier & PSU_06A & 2U_Riser1,rev MB,mitac signed key | 5 | MP | 庫存 | 8月28日 |

</details>

<details>
<summary>mayyun.chen (陳美雲 - MCT)</summary>

  Hi Josef,

  As we talked, pls release firmware EC and control table.

  1. EC FW à B089260010 (411B08900044)已發CPLD FW, **需發以下EC(需含411B08900048+411B08900044)** —AR: Mayyun, Josef (Due date: 8/27 before noon)

  2. **BIOS, BMC FW等此次需更新但尚未發的FW EC**

  3. **FWCT EC**

  Thanks,

  May Yun

</details>
