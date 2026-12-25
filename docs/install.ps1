# The MyFreeAPI Windows installer lives at https://myfreeapi.co/install.ps1
# This shim keeps old `iwr ... github.io ... | iex` one-liners working.
$ErrorActionPreference = 'Stop'
Invoke-Expression (Invoke-RestMethod -UseBasicParsing https://myfreeapi.co/install.ps1)
