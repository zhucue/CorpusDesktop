# docker run --rm -v "$PWD/tests/fixtures/p15/r:/w" -w /w rocker/r-ver:4.4.3 Rscript r_stats.R
if (!requireNamespace("irr", quietly = TRUE))
    install.packages("irr", repos = "https://cloud.r-project.org")
writeLines(c(R.version.string, paste("irr", packageVersion("irr")),
    "rocker/r-ver:4.4.3@sha256:3dae5d2eeddf74f10e0a81fb6b7ae350295e288000304f438b844b2c1e00fe2c"), "versions.txt")
cases <- read.csv("cases.csv")
out <- file("expected.csv", "w")
writeLines("case,statistic,p,z,low,high", out)
for (id in unique(cases$case)) {
    a <- subset(cases, case == id)
    x <- na.omit(a$x)
    y <- na.omit(a$y)
    method <- a$method[1]
    s <- p <- z <- lo <- hi <- NA_real_
    if (method == "kappa") {
        s <- irr::kappa2(data.frame(x,y))$value
    } else if (method == "wilson") {
        ci <- prop.test(x, y, correct = FALSE)$conf.int
        lo <- ci[1]
        hi <- ci[2]
    } else if (method == "spearman") {
        test <- cor.test(x, y, method = "spearman", exact = FALSE)
        s <- test$estimate
        p <- test$p.value
    } else {
        if (method == "mw") {
            test <- wilcox.test(x, y, exact = FALSE, correct = FALSE)
        } else {
            d <- round(x - y, 6)
            test <- wilcox.test(d[d != 0], exact = FALSE, correct = FALSE)
        }
        s <- test$statistic
        p <- test$p.value
        z <- qnorm(p / 2)
    }
    writeLines(paste(c(id, sprintf("%.17g", c(s,p,z,lo,hi))),collapse=","),out)
}
close(out)
