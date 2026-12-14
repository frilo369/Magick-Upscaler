; Auto-advance from extraction directly to Finish and clean up optional Explorer menu on uninstall.

!macro NSIS_HOOK_PREFINISHPAGE
  !undef MUI_FINISHPAGE_NOAUTOCLOSE
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\image\shell\MagickUpscaler"
!macroend
